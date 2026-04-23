import {
  ActionRowBuilder,
  EmbedBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
  type TextChannel,
} from "discord.js";
import { logger } from "../lib/logger";

export const SAY_MODAL_ID = "say_modal";
export const EMBED_MODAL_ID = "embed_modal";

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
