import {
  AuditLogEvent,
  type Channel,
  type Client,
  type GuildMember,
  type PartialGuildMember,
  type GuildBan,
  type PartialGuildBan,
  type TextChannel,
  EmbedBuilder,
  VerificationLevel,
} from "discord.js";
import { logger } from "../lib/logger";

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
export function handleChannelDelete(client: Client, channel: Channel): void {
  if (!("guild" in channel) || !channel.guild) return;
  const guildId = channel.guild.id;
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
export function handleBanAdd(client: Client, ban: GuildBan | PartialGuildBan): void {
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
  try {
    const auditLogs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberKick, limit: 3 });
    const kicked = auditLogs.entries.find(
      (entry) =>
        entry.target?.id === member.id && Date.now() - entry.createdTimestamp < 5_000,
    );
    if (!kicked) return; // voluntary leave — ignore
  } catch {
    return; // can't read audit log — skip to avoid false positives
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
export function handleMemberUpdate(
  client: Client,
  oldMember: GuildMember | PartialGuildMember,
  newMember: GuildMember | PartialGuildMember,
): void {
  if (!oldMember.roles || !newMember.roles) return;

  const removedRoles = oldMember.roles.cache.filter(
    (role) => !newMember.roles.cache.has(role.id),
  );
  if (removedRoles.size === 0) return;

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
