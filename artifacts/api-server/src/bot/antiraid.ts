import {
  type Client,
  type GuildMember,
  type TextChannel,
  EmbedBuilder,
  VerificationLevel,
} from "discord.js";
import { logger } from "../lib/logger";

const RAID_THRESHOLD = 5;
const RAID_WINDOW_MS = 10_000;
const AUTO_UNLOCK_MS = 5 * 60_000;

const joinLog = new Map<string, number[]>();
const lockedGuilds = new Map<string, VerificationLevel>();
const unlockTimers = new Map<string, ReturnType<typeof setTimeout>>();

async function sendRaidAlert(client: Client, guildId: string, description: string) {
  const channelId = process.env["DISCORD_LOG_CHANNEL_ID"];
  if (!channelId) return;
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) return;
  const embed = new EmbedBuilder()
    .setTitle("🚨 Anti-Raid System")
    .setDescription(description)
    .setColor(0xed4245)
    .setTimestamp();
  await (channel as TextChannel).send({ embeds: [embed] }).catch(() => {});
}

export async function lockdownGuild(client: Client, guildId: string, reason = "Manual lockdown"): Promise<boolean> {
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
    `🔒 **Server locked down!**\n**Reason:** ${reason}\n\nVerification level raised to **VERY HIGH**.\nThe server will auto-unlock in **5 minutes**, or an admin can run \`/lockdown off\`.`,
  );

  logger.warn({ guildId, reason }, "Server locked down (anti-raid)");
  return true;
}

export async function unlockGuild(client: Client, guildId: string, reason = "Manual unlock"): Promise<boolean> {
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
    logger.error({ err, guildId }, "Failed to restore verification level after lockdown");
  }

  await sendRaidAlert(
    client,
    guildId,
    `🔓 **Server unlocked.**\n**Reason:** ${reason}\n\nVerification level has been restored to its previous setting.`,
  );

  logger.info({ guildId, reason }, "Server unlocked (anti-raid)");
  return true;
}

export function isLocked(guildId: string): boolean {
  return lockedGuilds.has(guildId);
}

export function handleMemberJoin(client: Client, member: GuildMember): void {
  const guildId = member.guild.id;
  const now = Date.now();

  const existing = joinLog.get(guildId) ?? [];
  const recent = existing.filter((t) => now - t < RAID_WINDOW_MS);
  recent.push(now);
  joinLog.set(guildId, recent);

  logger.debug({ guildId, recentJoins: recent.length, threshold: RAID_THRESHOLD }, "Member join tracked");

  if (recent.length >= RAID_THRESHOLD && !lockedGuilds.has(guildId)) {
    logger.warn({ guildId, recentJoins: recent.length }, "Raid threshold exceeded — triggering lockdown");
    lockdownGuild(
      client,
      guildId,
      `Raid detected: **${recent.length} joins** in ${RAID_WINDOW_MS / 1000} seconds`,
    ).catch((err) => logger.error({ err }, "lockdownGuild failed"));
  }
}
