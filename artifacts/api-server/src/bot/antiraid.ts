import {
  AuditLogEvent,
  PermissionFlagsBits,
  type Channel,
  type Client,
  type GuildMember,
  type PartialGuildMember,
  type GuildBan,
  type PartialGuildBan,
  type Role,
  type TextChannel,
  EmbedBuilder,
  VerificationLevel,
} from "discord.js";
import { logger } from "../lib/logger";

// ─── Trusted users (bypass all anti-raid tracking & alerts) ───────────────────
const TRUSTED_USER_IDS = new Set([
  "1203145542113431703",
  "710145569410121799",
]);

// ─── Thresholds ────────────────────────────────────────────────────────────────
const JOIN_THRESHOLD = 5;
const JOIN_WINDOW_MS = 10_000;

const DELETE_THRESHOLD = 3;
const DELETE_WINDOW_MS = 10_000;

const BAN_THRESHOLD = 3;
const BAN_WINDOW_MS = 10_000;

const KICK_THRESHOLD = 5;
const KICK_WINDOW_MS = 15_000;

const ROLE_STRIP_THRESHOLD = 5;
const ROLE_STRIP_WINDOW_MS = 15_000;

const AUTO_UNLOCK_MS = 5 * 60_000;

// ─── Event logs (per-guild timestamps) ────────────────────────────────────────
const joinLog = new Map<string, number[]>();
const deleteLog = new Map<string, number[]>();
const banLog = new Map<string, number[]>();
const kickLog = new Map<string, number[]>();
const roleStripLog = new Map<string, number[]>();

// ─── Lockdown state ────────────────────────────────────────────────────────────
const lockedGuilds = new Map<string, VerificationLevel>();
const unlockTimers = new Map<string, ReturnType<typeof setTimeout>>();

// ─── Helpers ───────────────────────────────────────────────────────────────────

function track(log: Map<string, number[]>, guildId: string, windowMs: number): number {
  const now = Date.now();
  const existing = log.get(guildId) ?? [];
  const recent = existing.filter((t) => now - t < windowMs);
  recent.push(now);
  log.set(guildId, recent);
  return recent.length;
}

async function sendRaidAlert(client: Client, guildId: string, description: string) {
  const channelId = process.env["DISCORD_LOG_CHANNEL_ID"];
  if (!channelId) return;
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) return;
  const embed = new EmbedBuilder()
    .setTitle("🚨 Anti-Raid Alert")
    .setDescription(description)
    .setColor(0xed4245)
    .setTimestamp();
  await (channel as TextChannel).send({ embeds: [embed] }).catch(() => {});
}

async function getRecentExecutorId(
  guild: import("discord.js").Guild,
  type: AuditLogEvent,
  targetId?: string,
  withinMs = 8_000,
): Promise<string | null> {
  try {
    const logs = await guild.fetchAuditLogs({ type, limit: 5 });
    const entry = logs.entries.find((e) => {
      if (Date.now() - e.createdTimestamp > withinMs) return false;
      if (targetId && (e.target as { id?: string } | null)?.id !== targetId) return false;
      return true;
    });
    return entry?.executor?.id ?? null;
  } catch {
    return null;
  }
}

// ─── Lockdown ──────────────────────────────────────────────────────────────────

export async function lockdownGuild(
  client: Client,
  guildId: string,
  reason = "Manual lockdown",
): Promise<boolean> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild || lockedGuilds.has(guildId)) return false;

  const original = guild.verificationLevel;
  lockedGuilds.set(guildId, original);

  try {
    await guild.setVerificationLevel(VerificationLevel.VeryHigh, reason);
  } catch (err) {
    lockedGuilds.delete(guildId);
    logger.error({ err, guildId }, "Failed to set verification level during lockdown");
    return false;
  }

  const timer = setTimeout(
    () => unlockGuild(client, guildId, "Auto-unlocked after 5 minutes"),
    AUTO_UNLOCK_MS,
  );
  unlockTimers.set(guildId, timer);

  await sendRaidAlert(
    client,
    guildId,
    `🔒 **Server locked down!**\n**Reason:** ${reason}\n\nVerification level raised to **VERY HIGH**.\nAuto-unlock in **5 minutes**, or run \`/lockdown off\`.`,
  );

  logger.warn({ guildId, reason }, "Server locked down");
  return true;
}

export async function unlockGuild(
  client: Client,
  guildId: string,
  reason = "Manual unlock",
): Promise<boolean> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild || !lockedGuilds.has(guildId)) return false;

  const original = lockedGuilds.get(guildId)!;
  lockedGuilds.delete(guildId);

  const timer = unlockTimers.get(guildId);
  if (timer) {
    clearTimeout(timer);
    unlockTimers.delete(guildId);
  }

  try {
    await guild.setVerificationLevel(original, reason);
  } catch (err) {
    logger.error({ err, guildId }, "Failed to restore verification level");
  }

  await sendRaidAlert(
    client,
    guildId,
    `🔓 **Server unlocked.**\n**Reason:** ${reason}\n\nVerification level restored to previous setting.`,
  );

  logger.info({ guildId, reason }, "Server unlocked");
  return true;
}

export function isLocked(guildId: string): boolean {
  return lockedGuilds.has(guildId);
}

// ─── Trigger helper ────────────────────────────────────────────────────────────

function maybeLockdown(client: Client, guildId: string, alertMsg: string, shouldLock: boolean) {
  logger.warn({ guildId }, alertMsg);
  sendRaidAlert(client, guildId, alertMsg).catch(() => {});
  if (shouldLock && !lockedGuilds.has(guildId)) {
    lockdownGuild(client, guildId, alertMsg).catch((err) =>
      logger.error({ err }, "lockdownGuild failed"),
    );
  }
}

// ─── Event handlers ────────────────────────────────────────────────────────────

/** Requires: GatewayIntentBits.GuildMembers (privileged) */
export function handleMemberJoin(client: Client, member: GuildMember): void {
  const guildId = member.guild.id;
  const count = track(joinLog, guildId, JOIN_WINDOW_MS);
  logger.debug({ guildId, count }, "Member join tracked");

  if (count >= JOIN_THRESHOLD && !lockedGuilds.has(guildId)) {
    maybeLockdown(
      client,
      guildId,
      `⚠️ **Mass join detected** — ${count} members joined in ${JOIN_WINDOW_MS / 1000}s.\n🔒 Server locked down automatically.`,
      true,
    );
  }
}

/** Requires: GatewayIntentBits.Guilds (already enabled) */
export async function handleChannelDelete(client: Client, channel: Channel): Promise<void> {
  if (!("guild" in channel) || !channel.guild) return;
  const guild = channel.guild;
  const executorId = await getRecentExecutorId(guild, AuditLogEvent.ChannelDelete, channel.id);
  if (executorId && TRUSTED_USER_IDS.has(executorId)) {
    logger.debug({ guildId: guild.id, executorId }, "Channel delete by trusted user — skipped");
    return;
  }
  const guildId = guild.id;
  const count = track(deleteLog, guildId, DELETE_WINDOW_MS);
  logger.debug({ guildId, count }, "Channel delete tracked");

  if (count >= DELETE_THRESHOLD && !lockedGuilds.has(guildId)) {
    maybeLockdown(
      client,
      guildId,
      `⚠️ **Mass channel deletion detected** — ${count} channels deleted in ${DELETE_WINDOW_MS / 1000}s.\n🔒 Server locked down automatically. Check for a compromised admin account.`,
      true,
    );
  }
}

/** Requires: GatewayIntentBits.GuildModeration (not privileged) */
export async function handleBanAdd(client: Client, ban: GuildBan | PartialGuildBan): Promise<void> {
  const executorId = await getRecentExecutorId(ban.guild, AuditLogEvent.MemberBanAdd, ban.user?.id);
  if (executorId && TRUSTED_USER_IDS.has(executorId)) {
    logger.debug({ guildId: ban.guild.id, executorId }, "Ban by trusted user — skipped");
    return;
  }
  const guildId = ban.guild.id;
  const count = track(banLog, guildId, BAN_WINDOW_MS);
  logger.debug({ guildId, count }, "Ban tracked");

  if (count >= BAN_THRESHOLD && !lockedGuilds.has(guildId)) {
    maybeLockdown(
      client,
      guildId,
      `⚠️ **Mass ban detected** — ${count} members banned in ${BAN_WINDOW_MS / 1000}s.\n🔒 Server locked down automatically. Check for a compromised admin account.`,
      true,
    );
  }
}

/** Requires: GatewayIntentBits.GuildMembers (privileged) */
export async function handleMemberRemove(
  client: Client,
  member: GuildMember | PartialGuildMember,
): Promise<void> {
  const guild = member.guild;

  // Check audit log to confirm this was a kick, not a voluntary leave
  let kickExecutorId: string | null = null;
  try {
    const auditLogs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberKick, limit: 3 });
    const kicked = auditLogs.entries.find(
      (entry) =>
        entry.target?.id === member.id && Date.now() - entry.createdTimestamp < 5_000,
    );
    if (!kicked) return; // voluntary leave — ignore
    kickExecutorId = kicked.executor?.id ?? null;
  } catch {
    return; // can't read audit log — skip to avoid false positives
  }
  if (kickExecutorId && TRUSTED_USER_IDS.has(kickExecutorId)) {
    logger.debug({ guildId: guild.id, kickExecutorId }, "Kick by trusted user — skipped");
    return;
  }

  const guildId = guild.id;
  const count = track(kickLog, guildId, KICK_WINDOW_MS);
  logger.debug({ guildId, count }, "Kick tracked");

  if (count >= KICK_THRESHOLD && !lockedGuilds.has(guildId)) {
    maybeLockdown(
      client,
      guildId,
      `⚠️ **Mass kick detected** — ${count} members kicked in ${KICK_WINDOW_MS / 1000}s.\n🔒 Server locked down automatically. Check for a compromised admin account.`,
      true,
    );
  }
}

/** Requires: GatewayIntentBits.GuildMembers (privileged) */
export async function handleMemberUpdate(
  client: Client,
  oldMember: GuildMember | PartialGuildMember,
  newMember: GuildMember | PartialGuildMember,
): Promise<void> {
  if (!oldMember.roles || !newMember.roles) return;

  const removedRoles = oldMember.roles.cache.filter(
    (role) => !newMember.roles.cache.has(role.id),
  );
  if (removedRoles.size === 0) return;

  const executorId = await getRecentExecutorId(newMember.guild, AuditLogEvent.MemberRoleUpdate, newMember.id);
  if (executorId && TRUSTED_USER_IDS.has(executorId)) {
    logger.debug({ guildId: newMember.guild.id, executorId }, "Role strip by trusted user — skipped");
    return;
  }

  const guildId = newMember.guild.id;
  const count = track(roleStripLog, guildId, ROLE_STRIP_WINDOW_MS);
  logger.debug({ guildId, count, removedRoles: removedRoles.size }, "Role strip tracked");

  if (count >= ROLE_STRIP_THRESHOLD && !lockedGuilds.has(guildId)) {
    maybeLockdown(
      client,
      guildId,
      `⚠️ **Mass role removal detected** — roles stripped from ${count} members in ${ROLE_STRIP_WINDOW_MS / 1000}s.\n🔒 Server locked down automatically. Check for a compromised admin account.`,
      true,
    );
  }
}

// ─── Dangerous permission flags to watch ──────────────────────────────────────

function getDangerousPermNames(role: Role): string[] {
  const names: string[] = [];
  if (role.permissions.has(PermissionFlagsBits.Administrator)) names.push("Administrator");
  if (role.permissions.has(PermissionFlagsBits.ManageGuild)) names.push("Manage Server");
  if (role.permissions.has(PermissionFlagsBits.ManageRoles)) names.push("Manage Roles");
  if (role.permissions.has(PermissionFlagsBits.ManageChannels)) names.push("Manage Channels");
  if (role.permissions.has(PermissionFlagsBits.BanMembers)) names.push("Ban Members");
  if (role.permissions.has(PermissionFlagsBits.KickMembers)) names.push("Kick Members");
  if (role.permissions.has(PermissionFlagsBits.ManageWebhooks)) names.push("Manage Webhooks");
  if (role.permissions.has(PermissionFlagsBits.ManageNicknames)) names.push("Manage Nicknames");
  if (role.permissions.has(PermissionFlagsBits.MentionEveryone)) names.push("Mention Everyone");
  return names;
}

const roleCreateLog = new Map<string, number[]>();

/** Requires: GatewayIntentBits.Guilds (already enabled — active now) */
export async function handleRoleCreate(client: Client, role: Role): Promise<void> {
  const guildId = role.guild.id;

  // Check executor first — skip entirely for trusted users
  const executorId = await getRecentExecutorId(role.guild, AuditLogEvent.RoleCreate, role.id, 10_000);
  if (executorId && TRUSTED_USER_IDS.has(executorId)) {
    logger.debug({ guildId, executorId }, "Role create by trusted user — skipped");
    return;
  }

  const dangerousPerms = getDangerousPermNames(role);
  const hasDanger = dangerousPerms.length > 0;

  // Always alert immediately for dangerous permission roles
  if (hasDanger) {
    const createdBy = executorId ? `<@${executorId}>` : "Unknown";
    const permList = dangerousPerms.map((p) => `\`${p}\``).join(", ");
    maybeLockdown(
      client,
      guildId,
      `⚠️ **Unauthorized role creation!**\n\n**Role:** ${role.name}\n**Created by:** ${createdBy}\n**Dangerous permissions:** ${permList}\n\n🔒 Server locked down automatically.`,
      true,
    );
    logger.warn({ guildId, roleName: role.name, dangerousPerms }, "Dangerous role created");
    return;
  }

  // For non-dangerous roles, flag if many are created rapidly (3 in 10s)
  const count = track(roleCreateLog, guildId, 10_000);
  if (count >= 3) {
    maybeLockdown(
      client,
      guildId,
      `⚠️ **Mass role creation detected** — ${count} roles created in 10s.\n🔒 Server locked down automatically.`,
      true,
    );
    logger.warn({ guildId, count }, "Mass role creation");
  }
}

/** Requires: GatewayIntentBits.GuildMembers (privileged) */
export async function handleBotAdd(client: Client, member: GuildMember): Promise<void> {
  if (!member.user.bot) return;

  const guildId = member.guild.id;

  // Find who authorized the bot via audit log
  let authorizedBy = "Unknown";
  try {
    const logs = await member.guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 3 });
    const entry = logs.entries.find(
      (e) => (e.target as GuildMember | null)?.id === member.id && Date.now() - e.createdTimestamp < 15_000,
    );
    if (entry?.executor) {
      authorizedBy = `<@${entry.executor.id}> (${entry.executor.tag})`;
    }
  } catch { /* audit log unavailable */ }

  // Skip alert if a trusted user authorized the bot
  if (authorizedBy !== "Unknown") {
    const authId = authorizedBy.match(/<@(\d+)>/)?.[1];
    if (authId && TRUSTED_USER_IDS.has(authId)) {
      logger.debug({ guildId, botTag: member.user.tag, authId }, "Bot added by trusted user — skipped");
      return;
    }
  }

  // Alert for all other bot additions
  await sendRaidAlert(
    client,
    guildId,
    `🤖 **New bot added to the server!**\n\n**Bot:** ${member.user.tag} (<@${member.user.id}>)\n**Authorized by:** ${authorizedBy}\n\nIf this was not intentional, remove the bot immediately and check admin accounts.`,
  );

  logger.warn({ guildId, botTag: member.user.tag, botId: member.user.id, authorizedBy }, "Bot added to server");
}
