import {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  type VoiceConnection,
  type AudioPlayer,
} from "@discordjs/voice";
import {
  type ChatInputCommandInteraction,
  GuildMember,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import playdl from "play-dl";
import { logger } from "../lib/logger";

// ─── Set ffmpeg path ─────────────────────────────────────────────────────────
import ffmpegPath from "ffmpeg-static";
if (ffmpegPath) process.env["FFMPEG_PATH"] = ffmpegPath;

// ─── Per-guild player state ───────────────────────────────────────────────────
interface GuildPlayer {
  connection: VoiceConnection;
  player: AudioPlayer;
}
const guildPlayers = new Map<string, GuildPlayer>();

// ─── Command definitions ──────────────────────────────────────────────────────
export const playMusicCommand = new SlashCommandBuilder()
  .setName("playmusic")
  .setDescription("Play audio from a YouTube link in your voice channel")
  .addStringOption((opt) =>
    opt.setName("url").setDescription("YouTube video or playlist URL").setRequired(true),
  );

export const stopMusicCommand = new SlashCommandBuilder()
  .setName("stopmusic")
  .setDescription("Stop the music and disconnect from the voice channel");

// ─── Handlers ────────────────────────────────────────────────────────────────

export async function handlePlayMusic(interaction: ChatInputCommandInteraction): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const member = interaction.member as GuildMember;
  const voiceChannel = member.voice?.channel;

  if (!voiceChannel) {
    await interaction.editReply("You need to be in a voice channel first.");
    return;
  }

  const url = interaction.options.getString("url", true);

  const isValid = await playdl.validate(url);
  if (!isValid || isValid === "search") {
    await interaction.editReply("That doesn't look like a valid YouTube URL. Please paste a direct video link.");
    return;
  }

  const guild = interaction.guild!;

  // Disconnect any existing player in this guild
  const existing = guildPlayers.get(guild.id);
  if (existing) {
    existing.player.stop(true);
    existing.connection.destroy();
    guildPlayers.delete(guild.id);
  }

  // Join the voice channel
  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true,
  });

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 10_000);
  } catch {
    connection.destroy();
    await interaction.editReply("Could not connect to the voice channel — please try again.");
    return;
  }

  // Fetch stream info
  let streamInfo: Awaited<ReturnType<typeof playdl.stream>>;
  try {
    streamInfo = await playdl.stream(url, { quality: 2 });
  } catch (err) {
    connection.destroy();
    logger.error({ err }, "play-dl stream error");
    await interaction.editReply("Could not fetch audio from that URL. Make sure it's a public YouTube video.");
    return;
  }

  const resource = createAudioResource(streamInfo.stream, {
    inputType: streamInfo.type,
  });

  const player = createAudioPlayer();
  connection.subscribe(player);
  player.play(resource);

  guildPlayers.set(guild.id, { connection, player });

  // Fetch video info for the now-playing message
  let title = url;
  try {
    const info = await playdl.video_info(url);
    title = info.video_details.title ?? url;
  } catch {
    // non-critical — just show URL
  }

  player.on(AudioPlayerStatus.Idle, () => {
    guildPlayers.delete(guild.id);
    connection.destroy();
    logger.info({ guildId: guild.id }, "Music finished, disconnected");
  });

  player.on("error", (err) => {
    logger.error({ err, guildId: guild.id }, "Audio player error");
    guildPlayers.delete(guild.id);
    connection.destroy();
  });

  connection.on(VoiceConnectionStatus.Disconnected, () => {
    guildPlayers.delete(guild.id);
    connection.destroy();
  });

  await interaction.editReply(`▶️ Now playing: **${title}**`);
  logger.info({ guildId: guild.id, url, title }, "Music started");
}

export async function handleStopMusic(interaction: ChatInputCommandInteraction): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guild = interaction.guild!;
  const state = guildPlayers.get(guild.id);

  if (!state) {
    await interaction.editReply("Nothing is playing right now.");
    return;
  }

  state.player.stop(true);
  state.connection.destroy();
  guildPlayers.delete(guild.id);

  await interaction.editReply("⏹️ Stopped and disconnected.");
  logger.info({ guildId: guild.id }, "Music stopped by command");
}
