import {
  ActionRowBuilder,
  AttachmentBuilder,
  EmbedBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
  type TextChannel,
} from "discord.js";
import { logger } from "../lib/logger";

export const SAY_MODAL_ID = "say_modal";
export const EMBED_MODAL_ID = "embed_modal";
export const DISCOHOOK_MODAL_ID = "discohook_modal";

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
  await interaction.deferReply({ ephemeral: true });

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
  await interaction.deferReply({ ephemeral: true });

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

interface DiscohookEmbed {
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

async function fetchDiscohookShareUrl(url: string): Promise<DiscohookPayload | null> {
  try {
    const parsed = new URL(url);
    const shareId = parsed.searchParams.get("share");
    if (!shareId) return null;

    const res = await fetch(`https://discohook.app/api/v1/share/${shareId}`);
    if (!res.ok) return null;

    const rawText = await res.text();
    logger.info({ shareId, raw: rawText.slice(0, 2000) }, "Discohook share API raw response");

    const json = JSON.parse(rawText) as {
      data: { messages: Array<{ data: DiscohookMessage["data"]; reference?: Record<string, string> }> };
    };

    return {
      messages: json.data.messages.map((m) => ({ data: m.data, reference: m.reference })),
    };
  } catch {
    return null;
  }
}

async function resolveDiscohookUrl(url: string): Promise<DiscohookPayload | null> {
  const parsed = new URL(url);
  if (parsed.searchParams.has("share")) {
    return fetchDiscohookShareUrl(url);
  }
  return decodeDiscohookDataUrl(url);
}

function resolveAttachmentUrl(url: string, attachmentMap: Map<string, string>): string {
  if (url.startsWith("attachment://")) {
    const filename = url.slice("attachment://".length);
    return attachmentMap.get(filename) ?? url;
  }
  return url;
}

function buildEmbeds(raw: DiscohookEmbed[], attachmentMap: Map<string, string> = new Map()): EmbedBuilder[] {
  return raw.map((e) => {
    const embed = new EmbedBuilder();
    if (e.title) embed.setTitle(e.title);
    if (e.description) embed.setDescription(e.description);
    if (e.color != null) embed.setColor(e.color);
    if (e.url) embed.setURL(e.url);
    if (e.footer) embed.setFooter({ text: e.footer.text, iconURL: e.footer.icon_url });
    if (e.author) embed.setAuthor({ name: e.author.name, url: e.author.url, iconURL: e.author.icon_url });
    if (e.image?.url) embed.setImage(resolveAttachmentUrl(e.image.url, attachmentMap));
    if (e.thumbnail?.url) embed.setThumbnail(resolveAttachmentUrl(e.thumbnail.url, attachmentMap));
    if (e.timestamp) embed.setTimestamp(new Date(e.timestamp));
    if (e.fields?.length) {
      embed.addFields(
        e.fields.map((f) => ({ name: f.name, value: f.value, inline: f.inline ?? false })),
      );
    }
    return embed;
  });
}

export async function handleDiscohookCommand(interaction: ChatInputCommandInteraction) {
  const modal = new ModalBuilder()
    .setCustomId(DISCOHOOK_MODAL_ID)
    .setTitle("Send via Discohook URL");

  const urlInput = new TextInputBuilder()
    .setCustomId("discohook_url")
    .setLabel("Discohook Share URL")
    .setPlaceholder("https://discohook.app/?data=...")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true);

  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(urlInput),
  );

  await interaction.showModal(modal);
}

export async function handleDiscohookModal(interaction: ModalSubmitInteraction) {
  await interaction.deferReply({ ephemeral: true });

  const url = interaction.fields.getTextInputValue("discohook_url").trim();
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

  let sent = 0;
  for (const msg of payload.messages) {
    const rawContent = msg.data.content;
    const content = typeof rawContent === "string" && rawContent.trim() ? rawContent.trim() : undefined;
    // Build Discord attachments from Discohook attachment URLs.
    // URL can be in att.url directly, or in msg.reference keyed by attachment id.
    const files: AttachmentBuilder[] = [];
    const attachmentMap = new Map<string, string>();
    for (const att of msg.data.attachments ?? []) {
      const idKey = String(att.id ?? "");
      const fileUrl = att.url ?? msg.reference?.[idKey] ?? null;
      if (!fileUrl) continue;

      try {
        const fileRes = await fetch(fileUrl);
        if (!fileRes.ok) continue;

        // Determine filename — prefer explicit name, fall back to URL path, then content-type
        let name = att.filename ?? att.name ?? fileUrl.split("/").pop()?.split("?")[0] ?? "";
        if (!name || !name.includes(".")) {
          const ct = fileRes.headers.get("content-type") ?? "";
          const extMap: Record<string, string> = {
            "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif",
            "image/webp": "webp", "application/pdf": "pdf",
            "text/plain": "txt", "application/zip": "zip",
            "video/mp4": "mp4", "audio/mpeg": "mp3",
          };
          const ext = extMap[ct.split(";")[0].trim()] ?? "bin";
          name = name || `file.${ext}`;
        }

        const buffer = Buffer.from(await fileRes.arrayBuffer());
        files.push(new AttachmentBuilder(buffer, { name }));
        attachmentMap.set(name, `attachment://${name}`);
        logger.info({ name, fileUrl }, "Fetched Discohook attachment");
      } catch (err) {
        logger.warn({ err, fileUrl }, "Could not fetch Discohook attachment");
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
    await interaction.editReply(
      "Nothing was sent — the Discohook share appears to have no content or embeds. Make sure you've added text or an embed in Discohook before sharing.",
    );
    return;
  }

  logger.info({ userId: interaction.user.id, channelId: channel.id, sent }, "Bot sent Discohook message");
  await interaction.editReply(`Done! Sent ${sent} message${sent !== 1 ? "s" : ""}.`);
}
