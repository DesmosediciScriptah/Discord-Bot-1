import {
  ActionRowBuilder,
  AttachmentBuilder,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
  type TextChannel,
  type Role,
} from "discord.js";
import { logger } from "../lib/logger";

export const SAY_MODAL_ID = "say_modal";
export const EMBED_MODAL_ID = "embed_modal";

// ─── /sendfiles ───────────────────────────────────────────────────────────────

/** How many file slots to expose in /sendfiles (Discord max per message = 10) */
export const SENDFILES_SLOT_COUNT = 10;

export async function handleSendFilesCommand(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const channel = interaction.channel as TextChannel | null;
  if (!channel) {
    await interaction.editReply("Could not find the channel to send in.");
    return;
  }

  const message = interaction.options.getString("message")?.trim().replace(/\\n/g, "\n") ?? undefined;

  // Collect all provided attachment options
  const attachments = Array.from(
    { length: SENDFILES_SLOT_COUNT },
    (_, i) => interaction.options.getAttachment(`file${i + 1}`),
  ).filter(Boolean) as NonNullable<ReturnType<typeof interaction.options.getAttachment>>[];

  if (attachments.length === 0 && !message) {
    await interaction.editReply("Please provide at least one file or a message.");
    return;
  }

  // Download all files in parallel
  const fetchResults = await Promise.allSettled(
    attachments.map(async (att) => {
      const res = await fetch(att.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buffer = Buffer.from(await res.arrayBuffer());
      logger.info({ name: att.name, contentType: att.contentType }, "Fetched sendfiles attachment");
      return new AttachmentBuilder(buffer, { name: att.name });
    }),
  );

  const files: AttachmentBuilder[] = [];
  for (const result of fetchResults) {
    if (result.status === "fulfilled") {
      files.push(result.value);
    } else {
      logger.warn({ err: result.reason }, "Could not fetch sendfiles attachment");
    }
  }

  if (files.length === 0 && !message) {
    await interaction.editReply("All file downloads failed. Please try again.");
    return;
  }

  // Discord limits 10 files per message — send in batches if needed
  const BATCH = 10;
  let sent = 0;
  for (let i = 0; i < Math.max(1, Math.ceil(files.length / BATCH)); i++) {
    const batch = files.slice(i * BATCH, (i + 1) * BATCH);
    const payload: { content?: string; files?: AttachmentBuilder[] } = {};
    if (i === 0 && message) payload.content = message;
    if (batch.length > 0) payload.files = batch;
    if (!payload.content && !payload.files?.length) continue;
    await channel.send(payload);
    sent++;
  }

  logger.info({ userId: interaction.user.id, channelId: channel.id, fileCount: files.length }, "Bot sent files");
  await interaction.editReply(
    `Done! Sent ${files.length} file${files.length !== 1 ? "s" : ""}${message ? " with message" : ""}.`,
  );
}

// ─── /say ─────────────────────────────────────────────────────────────────────

export async function handleSayCommand(interaction: ChatInputCommandInteraction) {
  const modal = new ModalBuilder()
    .setCustomId(SAY_MODAL_ID)
    .setTitle("Send a Message as Bot");

  const messageInput = new TextInputBuilder()
    .setCustomId("say_message")
    .setLabel("Message")
    .setPlaceholder("Type or paste your message here...")
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(2000)
    .setRequired(true);

  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(messageInput),
  );

  await interaction.showModal(modal);
}

export async function handleSayModal(interaction: ModalSubmitInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const message = interaction.fields.getTextInputValue("say_message").trim();
  const channel = interaction.channel as TextChannel | null;
  if (!channel) {
    await interaction.editReply("Could not find the channel to send in.");
    return;
  }

  await channel.send({ content: message });
  logger.info({ userId: interaction.user.id, channelId: channel.id }, "Bot sent plain message");
  await interaction.editReply("Message sent!");
}

// ─── /embed ───────────────────────────────────────────────────────────────────

export async function handleEmbedCommand(interaction: ChatInputCommandInteraction) {
  const modal = new ModalBuilder()
    .setCustomId(EMBED_MODAL_ID)
    .setTitle("Send an Embed as Bot");

  const titleInput = new TextInputBuilder()
    .setCustomId("embed_title")
    .setLabel("Title (optional)")
    .setPlaceholder("Embed title...")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(256)
    .setRequired(false);

  const colorInput = new TextInputBuilder()
    .setCustomId("embed_color")
    .setLabel("Color (hex, e.g. #5865F2 — optional)")
    .setPlaceholder("#5865F2")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(7)
    .setRequired(false);

  const descriptionInput = new TextInputBuilder()
    .setCustomId("embed_description")
    .setLabel("Message / Description")
    .setPlaceholder("Type or paste your embed content here...")
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(4000)
    .setRequired(true);

  const footerInput = new TextInputBuilder()
    .setCustomId("embed_footer")
    .setLabel("Footer (optional)")
    .setPlaceholder("Footer text...")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(2048)
    .setRequired(false);

  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(titleInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(colorInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(descriptionInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(footerInput),
  );

  await interaction.showModal(modal);
}

export async function handleEmbedModal(interaction: ModalSubmitInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const title = interaction.fields.getTextInputValue("embed_title").trim() || null;
  const colorRaw = interaction.fields.getTextInputValue("embed_color").trim();
  const description = interaction.fields.getTextInputValue("embed_description").trim();
  const footer = interaction.fields.getTextInputValue("embed_footer").trim() || null;

  let color: number = 0x5865f2;
  if (colorRaw) {
    const parsed = parseInt(colorRaw.replace("#", ""), 16);
    if (!isNaN(parsed)) color = parsed;
  }

  const embed = new EmbedBuilder().setDescription(description).setColor(color);
  if (title) embed.setTitle(title);
  if (footer) embed.setFooter({ text: footer });

  const channel = interaction.channel as TextChannel | null;
  if (!channel) {
    await interaction.editReply("Could not find the channel to send in.");
    return;
  }

  await channel.send({ embeds: [embed] });
  logger.info({ userId: interaction.user.id, channelId: channel.id }, "Bot sent embed message");
  await interaction.editReply("Embed sent!");
}

// ─── /discohook ───────────────────────────────────────────────────────────────

interface DiscohookField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface DiscohookEmbed {
  title?: string;
  description?: string;
  color?: number;
  url?: string;
  footer?: { text: string; icon_url?: string };
  author?: { name: string; url?: string; icon_url?: string };
  image?: { url: string };
  thumbnail?: { url: string };
  fields?: DiscohookField[];
  timestamp?: string;
}

interface DiscohookAttachment {
  id?: string | number;
  filename?: string;
  name?: string;
  url?: string;
  description?: string;
}

interface DiscohookMessage {
  data: {
    content?: string | null;
    embeds?: DiscohookEmbed[];
    attachments?: DiscohookAttachment[];
  };
  reference?: Record<string, string>;
}

interface DiscohookPayload {
  messages: DiscohookMessage[];
}

function decodeDiscohookDataUrl(url: string): DiscohookPayload | null {
  try {
    const parsed = new URL(url);
    const data = parsed.searchParams.get("data");
    if (!data) return null;
    const json = Buffer.from(data, "base64").toString("utf-8");
    return JSON.parse(json) as DiscohookPayload;
  } catch {
    return null;
  }
}

/** Extract a shareId from any known Discohook URL format:
 *  - https://discohook.app/?share=XXXX
 *  - https://share.discohook.app/go/XXXX   (short-link redirect)
 *  - https://discohook.app/go/XXXX
 */
function extractDiscohookShareId(url: string): string | null {
  try {
    const parsed = new URL(url);
    // ?share= query param
    const fromQuery = parsed.searchParams.get("share");
    if (fromQuery) return fromQuery;
    // /go/<id> path segment
    const goMatch = parsed.pathname.match(/\/go\/([A-Za-z0-9_-]+)/);
    if (goMatch) return goMatch[1];
    return null;
  } catch {
    return null;
  }
}

async function fetchDiscohookShareUrl(url: string): Promise<DiscohookPayload | null> {
  try {
    const shareId = extractDiscohookShareId(url);
    if (!shareId) return null;

    // Try v1 API first, then fall back to an alternate endpoint format
    const endpoints = [
      `https://discohook.app/api/v1/share/${shareId}`,
      `https://discohook.app/api/share/${shareId}`,
    ];

    let rawText: string | null = null;
    for (const endpoint of endpoints) {
      const res = await fetch(endpoint, {
        headers: { "Accept": "application/json" },
      });
      if (res.ok) {
        rawText = await res.text();
        logger.info({ shareId, endpoint, raw: rawText.slice(0, 3000) }, "Discohook share API raw response");
        break;
      }
      logger.warn({ shareId, endpoint, status: res.status }, "Discohook API endpoint failed");
    }

    if (!rawText) return null;

    const json = JSON.parse(rawText) as {
      data: { messages: Array<{ data: DiscohookMessage["data"]; reference?: Record<string, string> }> };
    };

    const msgs = json?.data?.messages;
    if (!Array.isArray(msgs)) {
      logger.warn({ shareId, rawText: rawText.slice(0, 500) }, "Discohook: unexpected API response shape");
      return null;
    }

    return {
      messages: msgs.map((m) => ({ data: m.data, reference: m.reference })),
    };
  } catch (err) {
    logger.error({ err }, "fetchDiscohookShareUrl error");
    return null;
  }
}

export async function resolveDiscohookUrl(url: string): Promise<DiscohookPayload | null> {
  try {
    const parsed = new URL(url);
    if (parsed.searchParams.has("share") || parsed.pathname.includes("/go/") ||
        parsed.hostname === "share.discohook.app") {
      return fetchDiscohookShareUrl(url);
    }
    return decodeDiscohookDataUrl(url);
  } catch (err) {
    logger.warn({ err, url }, "resolveDiscohookUrl failed to parse URL");
    return null;
  }
}

function resolveAttachmentUrl(url: string, attachmentMap: Map<string, string>): string {
  if (url.startsWith("attachment://")) {
    const filename = url.slice("attachment://".length);
    return attachmentMap.get(filename) ?? url;
  }
  return url;
}

export function buildEmbeds(raw: DiscohookEmbed[], attachmentMap: Map<string, string> = new Map()): EmbedBuilder[] {
  const results: EmbedBuilder[] = [];
  for (const e of raw) {
    const embed = new EmbedBuilder();
    let hasContent = false;

    if (e.title) { embed.setTitle(e.title); hasContent = true; }
    if (e.description) { embed.setDescription(e.description); hasContent = true; }
    if (e.color != null) { embed.setColor(e.color); hasContent = true; }
    if (e.url) { embed.setURL(e.url); hasContent = true; }
    if (e.footer) { embed.setFooter({ text: e.footer.text, iconURL: e.footer.icon_url }); hasContent = true; }
    if (e.author) { embed.setAuthor({ name: e.author.name, url: e.author.url, iconURL: e.author.icon_url }); hasContent = true; }
    if (e.timestamp) { embed.setTimestamp(new Date(e.timestamp)); hasContent = true; }
    if (e.fields?.length) {
      embed.addFields(e.fields.map((f) => ({ name: f.name, value: f.value, inline: f.inline ?? false })));
      hasContent = true;
    }

    // Set image/thumbnail: accept attachment:// refs only when we actually have the file in the map
    if (e.image?.url) {
      if (e.image.url.startsWith("attachment://")) {
        const filename = e.image.url.slice("attachment://".length);
        const resolved = attachmentMap.get(filename);
        if (resolved) { embed.setImage(resolved); hasContent = true; }
      } else {
        embed.setImage(e.image.url); hasContent = true;
      }
    }
    if (e.thumbnail?.url) {
      if (e.thumbnail.url.startsWith("attachment://")) {
        const filename = e.thumbnail.url.slice("attachment://".length);
        const resolved = attachmentMap.get(filename);
        if (resolved) { embed.setThumbnail(resolved); hasContent = true; }
      } else {
        embed.setThumbnail(e.thumbnail.url); hasContent = true;
      }
    }

    // Skip embeds that have no actual content (e.g. image-only embeds with unresolvable local files)
    if (hasContent) results.push(embed);
  }
  return results;
}

export async function handleDiscohookCommand(interaction: ChatInputCommandInteraction) {
  logger.info({ userId: interaction.user.id, channelId: interaction.channelId }, "handleDiscohookCommand called");
  try {
    // Fallback to modal if the client is still using the old cached command definition (no url option)
    const rawUrl = interaction.options.getString("url");
    if (!rawUrl) {
      logger.info("discohook: no url option, showing modal fallback");
      const modal = new ModalBuilder()
        .setCustomId("discohook_modal_fallback")
        .setTitle("Send via Discohook URL");
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId("discohook_url")
            .setLabel("Discohook Share URL")
            .setPlaceholder("https://discohook.app/?share=xxxxxx")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true),
        ),
      );
      await interaction.showModal(modal);
      return;
    }

    logger.info({ url: rawUrl }, "discohook: deferring reply");
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const url = rawUrl.trim();
    const extraAttachments = (["file1", "file2", "file3"] as const)
      .map((n) => interaction.options.getAttachment(n))
      .filter(Boolean)
      .map((a) => ({ url: a!.url, name: a!.name }));

    await _doDiscohookSend(interaction, url, extraAttachments);
  } catch (err) {
    logger.error({ err }, "handleDiscohookCommand uncaught error");
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply("An error occurred. Please try again.");
      } else {
        await interaction.reply({ content: "An error occurred. Please try again.", flags: MessageFlags.Ephemeral });
      }
    } catch (replyErr) {
      logger.error({ err: replyErr }, "handleDiscohookCommand failed to send error reply");
    }
  }
}

export async function handleDiscohookFallbackModal(interaction: ModalSubmitInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const url = interaction.fields.getTextInputValue("discohook_url").trim();
  await _doDiscohookSend(interaction, url, []);
}

async function _doDiscohookSend(
  interaction: ChatInputCommandInteraction | ModalSubmitInteraction,
  url: string,
  extraAttachments: Array<{ url: string; name: string | null }>,
): Promise<void> {
  const channel = interaction.channel as TextChannel | null;

  if (!channel) {
    await interaction.editReply("Could not find the channel to send in.");
    return;
  }

  const payload = await resolveDiscohookUrl(url);

  if (!payload || !payload.messages?.length) {
    await interaction.editReply(
      "Could not read that Discohook URL. Make sure you're copying the full share URL from Discohook (e.g. `https://discohook.app/?share=xxxxxx` or `https://discohook.app/?data=...`).",
    );
    return;
  }

  const MIME_EXT: Record<string, string> = {
    "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg",
    "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg",
    "application/pdf": "pdf",
    "application/msword": "doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.ms-excel": "xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.ms-powerpoint": "ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "text/plain": "txt", "text/html": "html", "text/csv": "csv",
    "application/json": "json",
    "application/zip": "zip", "application/x-zip-compressed": "zip",
    "application/x-rar-compressed": "rar", "application/x-7z-compressed": "7z",
    "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
    "audio/mpeg": "mp3", "audio/ogg": "ogg", "audio/wav": "wav",
  };

  let sent = 0;
  for (let msgIdx = 0; msgIdx < payload.messages.length; msgIdx++) {
    const msg = payload.messages[msgIdx];
    const rawContent = msg.data.content;
    const content = typeof rawContent === "string" && rawContent.trim() ? rawContent.trim() : undefined;

    // Build Discord attachments from Discohook attachment URLs.
    // Files can live in msg.data.attachments OR only in msg.reference (keyed by id/filename).
    const attachmentMap = new Map<string, string>();
    const rawAttachments = msg.data.attachments ?? [];
    const reference = msg.reference ?? {};
    logger.info({ attachmentCount: rawAttachments.length, referenceKeys: Object.keys(reference) }, "Discohook attachments raw");

    // Build a deduplicated map of CDN URL → name hints to fetch.
    const toFetch = new Map<string, string[]>(); // cdnUrl → nameHints

    const addToFetch = (cdnUrl: string, ...hints: (string | undefined | null)[]) => {
      if (!cdnUrl?.startsWith("http")) return;
      const existing = toFetch.get(cdnUrl);
      const clean = hints.filter(Boolean) as string[];
      if (existing) { clean.forEach(h => { if (!existing.includes(h)) existing.push(h); }); }
      else toFetch.set(cdnUrl, clean);
    };

    for (const att of rawAttachments) {
      const idKey = String(att.id ?? "");
      const cdnUrl = (att.url?.startsWith("http") ? att.url : null)
        ?? reference[idKey]
        ?? (att.filename ? reference[att.filename] : undefined)
        ?? (att.name ? reference[att.name] : undefined)
        ?? null;
      if (cdnUrl) addToFetch(cdnUrl, att.filename, att.name, idKey, cdnUrl.split("/").pop()?.split("?")[0]);
      else logger.warn({ att }, "Discohook attachment has no resolvable URL, skipping");
    }

    // Also scan reference values for any CDN URLs not covered by rawAttachments
    for (const [refKey, refUrl] of Object.entries(reference)) {
      if (!refUrl?.startsWith("http")) continue;
      addToFetch(refUrl, refKey, refUrl.split("/").pop()?.split("?")[0]);
    }

    const fetchResults = await Promise.allSettled(
      Array.from(toFetch.entries()).map(async ([cdnUrl, nameHints]) => {
        const fileRes = await fetch(cdnUrl, { headers: { "User-Agent": "DiscordBot (IQbroker, 1.0)" } });
        if (!fileRes.ok) {
          logger.warn({ status: fileRes.status, cdnUrl }, "Discohook attachment fetch failed");
          return null;
        }
        const ct = fileRes.headers.get("content-type") ?? "";
        const ctBase = ct.split(";")[0].trim().toLowerCase();
        let name = nameHints.find(h => h?.includes(".")) ?? nameHints[0] ?? "";
        if (!name || !name.includes(".")) {
          const ext = MIME_EXT[ctBase] ?? "bin";
          name = name ? `${name}.${ext}` : `file.${ext}`;
        }
        const buffer = Buffer.from(await fileRes.arrayBuffer());
        logger.info({ name, cdnUrl, contentType: ctBase }, "Fetched Discohook attachment");
        return { builder: new AttachmentBuilder(buffer, { name }), name, nameHints };
      }),
    );

    const files: AttachmentBuilder[] = [];
    for (const result of fetchResults) {
      if (result.status === "fulfilled" && result.value) {
        const { builder, name, nameHints } = result.value;
        files.push(builder);
        attachmentMap.set(name, `attachment://${name}`);
        for (const hint of nameHints) {
          if (hint && !attachmentMap.has(hint)) attachmentMap.set(hint, `attachment://${name}`);
        }
      } else if (result.status === "rejected") {
        logger.warn({ err: result.reason }, "Could not fetch Discohook attachment");
      }
    }

    // For the first message, also append any files attached directly to the /discohook command.
    // Pass the Discord CDN URL directly to AttachmentBuilder — no need to re-download ourselves.
    if (msgIdx === 0 && extraAttachments.length > 0) {
      for (const att of extraAttachments) {
        if (!att) continue;
        const name = att.name ?? "file";
        files.push(new AttachmentBuilder(att.url, { name }));
        logger.info({ name, url: att.url }, "Added command attachment");
      }
    }

    const embeds = buildEmbeds(msg.data.embeds ?? [], attachmentMap);
    logger.info({ content, embedCount: embeds.length, fileCount: files.length }, "Discohook message data");

    try {
      const sendPayload: { content?: string; embeds?: EmbedBuilder[]; files?: AttachmentBuilder[] } = {};
      if (content) sendPayload.content = content;
      if (embeds.length > 0) sendPayload.embeds = embeds;
      if (files.length > 0) sendPayload.files = files;

      if (!sendPayload.content && !sendPayload.embeds && !sendPayload.files) {
        logger.warn("Skipping empty Discohook message (no content, embeds, or attachments)");
        continue;
      }

      await channel.send(sendPayload);
      sent++;
    } catch (err) {
      logger.error({ err }, "Failed to send Discohook message part");
    }
  }

  if (sent === 0) {
    const diagLines: string[] = ["**Nothing was sent.** Here's what the bot found in your share:"];
    for (let i = 0; i < payload.messages.length; i++) {
      const m = payload.messages[i];
      const hasContent = typeof m.data.content === "string" && m.data.content.trim();
      const embedCount = m.data.embeds?.length ?? 0;
      const attCount = m.data.attachments?.length ?? 0;
      diagLines.push(`• Message ${i + 1}: content=${hasContent ? "✅" : "❌ (empty)"}, embeds=${embedCount}, attachments=${attCount}`);
    }
    diagLines.push(
      "",
      "**Note:** Discohook share links don't include uploaded files. Attach images directly to the `/discohook` command using the `file1`/`file2`/`file3` options.",
    );
    await interaction.editReply(diagLines.join("\n"));
    return;
  }

  logger.info({ userId: interaction.user.id, channelId: channel.id, sent }, "Bot sent Discohook message");
  await interaction.editReply(`Done! Sent ${sent} message${sent !== 1 ? "s" : ""}.`);
}

// ─── /dmrole ──────────────────────────────────────────────────────────────────

export async function handleDmRoleCommand(interaction: ChatInputCommandInteraction) {
  logger.info({ userId: interaction.user.id }, "handleDmRoleCommand called");
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const role = interaction.options.getRole("role", true) as Role;
  const message = interaction.options.getString("message", true).replace(/\\n/g, "\n");

  // Collect up to 3 attached files — pass CDN URLs directly, no re-download needed
  const fileBuilders: AttachmentBuilder[] = (["file1", "file2", "file3"] as const)
    .map((n) => interaction.options.getAttachment(n))
    .filter((a): a is NonNullable<typeof a> => a !== null)
    .map((a) => new AttachmentBuilder(a.url, { name: a.name }));

  const guild = interaction.guild;
  if (!guild) {
    await interaction.editReply("This command must be used inside a server.");
    return;
  }

  // Fetch all members so the cache is complete
  await guild.members.fetch();

  const targets = role.members;
  if (targets.size === 0) {
    await interaction.editReply(`No members found with the **${role.name}** role.`);
    return;
  }

  logger.info({ roleId: role.id, roleName: role.name, count: targets.size }, "Starting mass DM");

  let sent = 0;
  let failed = 0;

  for (const [, member] of targets) {
    // Small delay between DMs to stay well within Discord's rate limits
    await new Promise((r) => setTimeout(r, 500));
    try {
      const personalised = message.replace(/\{mention\}/gi, `<@${member.id}>`);
      await member.send({
        content: personalised,
        ...(fileBuilders.length > 0 ? { files: fileBuilders } : {}),
      });
      sent++;
      logger.info({ userId: member.id }, "DM sent");
    } catch (err) {
      failed++;
      logger.warn({ err, userId: member.id }, "Could not DM member (DMs likely disabled)");
    }
  }

  logger.info({ roleId: role.id, sent, failed }, "Mass DM complete");
  await interaction.editReply(
    `Done! Sent DMs to **${sent}** member${sent !== 1 ? "s" : ""} with the **${role.name}** role.` +
      (failed > 0 ? `\n⚠️ Could not reach **${failed}** member${failed !== 1 ? "s" : ""} (DMs disabled).` : ""),
  );
}
