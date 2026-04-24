import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  WebhookClient,
  AttachmentBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Collection,
  type Guild,
  type Message,
  type ModalSubmitInteraction,
  type TextChannel,
} from "discord.js";
import { randomBytes } from "node:crypto";
import { db } from "@workspace/db";
import { ticketsTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import { logger } from "../lib/logger";

export const TICKET_BTN_ID = "create_ticket_btn";
export const TICKET_MODAL_ID = "ticket_modal";

const TICKET_LOGS_CHANNEL_ID = "1497120037222355005";

function generateTicketId(): string {
  return randomBytes(3).toString("hex").toUpperCase();
}

function getWebhookClient(): WebhookClient | null {
  const url = process.env["DISCORD_LOG_WEBHOOK"];
  if (!url) return null;
  return new WebhookClient({ url });
}

// ─── Transcript ───────────────────────────────────────────────────────────────

async function fetchAllMessages(channel: TextChannel): Promise<Message[]> {
  const all: Message[] = [];
  let before: string | undefined = undefined;

  while (true) {
    const batch: Collection<string, Message> = await channel.messages.fetch({
      limit: 100,
      ...(before ? { before } : {}),
    });
    if (batch.size === 0) break;
    all.push(...batch.values());
    before = batch.last()?.id;
    if (batch.size < 100) break;
  }

  return all.reverse(); // oldest first
}

async function sendTranscript(
  logsChannel: TextChannel,
  ticket: { ticketId: string; discordUserId: string; discordUsername: string; subject: string; email: string; accountNumber: string | null; createdAt?: Date },
  messages: Message[],
  closedBy: string,
) {
  // Build plain text transcript
  const lines: string[] = [
    `Ticket Transcript — #${ticket.ticketId}`,
    `Opened by: ${ticket.discordUsername} (${ticket.discordUserId})`,
    `Subject: ${ticket.subject}`,
    `Closed by: ${closedBy}`,
    `Messages: ${messages.length}`,
    `${"─".repeat(60)}`,
    "",
  ];

  for (const msg of messages) {
    if (msg.author.bot && msg.embeds.length > 0 && !msg.content) continue; // skip pure embed-only bot messages (header, close notice)
    const ts = msg.createdAt.toISOString().replace("T", " ").slice(0, 19);
    const tag = msg.author.tag;
    const content = msg.content || (msg.embeds.length > 0 ? "[embed]" : "[attachment]");
    lines.push(`[${ts}] ${tag}: ${content}`);
    for (const att of msg.attachments.values()) {
      lines.push(`  📎 ${att.url}`);
    }
  }

  const transcriptBuffer = Buffer.from(lines.join("\n"), "utf-8");
  const attachment = new AttachmentBuilder(transcriptBuffer, {
    name: `transcript-${ticket.ticketId}.txt`,
  });

  const summaryEmbed = new EmbedBuilder()
    .setTitle(`📋 Ticket Transcript — #${ticket.ticketId}`)
    .setColor(0x5865f2)
    .addFields(
      { name: "Opened By", value: `<@${ticket.discordUserId}> (${ticket.discordUsername})`, inline: false },
      { name: "Subject", value: ticket.subject, inline: true },
      { name: "IQbroker Email", value: `||${ticket.email}||`, inline: true },
      { name: "Account Number", value: ticket.accountNumber ? `||${ticket.accountNumber}||` : "N/A", inline: true },
      { name: "Closed By", value: closedBy, inline: true },
      { name: "Total Messages", value: String(messages.length), inline: true },
    )
    .setFooter({ text: `Ticket ID: ${ticket.ticketId}` })
    .setTimestamp();

  await logsChannel.send({ embeds: [summaryEmbed], files: [attachment] });
}

async function closeTicket(
  channel: TextChannel,
  ticket: { ticketId: string; discordUserId: string; discordUsername: string; subject: string; email: string; accountNumber: string | null },
  closedById: string,
  closedByTag: string,
) {
  // Mark closed in DB
  await db.update(ticketsTable).set({ status: "closed" }).where(eq(ticketsTable.channelId, channel.id));

  // Closed notice
  const closedEmbed = new EmbedBuilder()
    .setTitle("🔒  Ticket Closed")
    .setDescription(
      `This ticket has been closed by <@${closedById}>.\n` +
      `Generating transcript and deleting channel shortly...`,
    )
    .setColor(0xed4245)
    .setTimestamp();
  await channel.send({ embeds: [closedEmbed] });

  // Fetch all messages for transcript
  let messages: Message[] = [];
  try {
    messages = await fetchAllMessages(channel);
  } catch (err) {
    logger.error({ err }, "Failed to fetch messages for transcript");
  }

  // Send transcript to ticket-logs channel
  try {
    const logsChannel = await channel.guild.channels.fetch(TICKET_LOGS_CHANNEL_ID).catch(() => null);
    if (logsChannel && logsChannel.isTextBased()) {
      await sendTranscript(
        logsChannel as TextChannel,
        ticket,
        messages,
        `<@${closedById}> (${closedByTag})`,
      );
    } else {
      logger.warn({ channelId: TICKET_LOGS_CHANNEL_ID }, "Ticket-logs channel not found or not a text channel");
    }
  } catch (err) {
    logger.error({ err }, "Failed to send transcript");
  }

  logger.info({ ticketId: ticket.ticketId, closedBy: closedById }, "Ticket closed, transcript sent");

  // Delete channel after short delay
  setTimeout(async () => {
    await channel.delete().catch(() => {});
  }, 5000);
}

// ─── Panel ────────────────────────────────────────────────────────────────────

export async function handleTicketPanel(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!interaction.guild) {
    await interaction.editReply("This command can only be used in a server.");
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle("⚡ SmartFinance Trading Support")
    .setDescription(
      "Need help with your SFX Trading account or platform tools? Click the button below to open a support ticket and connect with our team.\n\n" +
      "**Ticket Guidelines**\n" +
      "- ⚠️ **Protect your account**: Never share your SFX login credentials, recovery phrases, or passwords.\n\n" +
      "- 📊 **Be Specific**: Include screenshots or trade IDs (if applicable) to help us resolve your issue faster.\n\n" +
      "- 🛡️ **Secure Channel**: A private channel will be created exclusively for you and the support staff.\n\n" +
      "**[IMPORTANT!]**\n" +
      "Official staff will never DM you first asking for funds or account access. Stay sharp.",
    )
    .setColor(0x5865f2)
    .setFooter({ text: "SmartFinance Support System" })
    .setTimestamp();

  const button = new ButtonBuilder()
    .setCustomId(TICKET_BTN_ID)
    .setLabel("Create Support Ticket")
    .setStyle(ButtonStyle.Primary)
    .setEmoji("🎫");

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(button);

  await interaction.channel?.send({ embeds: [embed], components: [row] });
  await interaction.editReply("Support panel posted!");
}

// ─── Button → Modal ───────────────────────────────────────────────────────────

export async function handleTicketButton(interaction: ButtonInteraction) {
  const modal = new ModalBuilder()
    .setCustomId(TICKET_MODAL_ID)
    .setTitle("Create Support Ticket");

  const emailInput = new TextInputBuilder()
    .setCustomId("ticket_email")
    .setLabel("IQbroker Registered Email")
    .setPlaceholder("example@email.com")
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  const accountInput = new TextInputBuilder()
    .setCustomId("ticket_account")
    .setLabel("Account Number (if applicable)")
    .setPlaceholder("123456789")
    .setStyle(TextInputStyle.Short)
    .setRequired(false);

  const subjectInput = new TextInputBuilder()
    .setCustomId("ticket_subject")
    .setLabel("Subject")
    .setPlaceholder("Short summary of your issue")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(100)
    .setRequired(true);

  const descriptionInput = new TextInputBuilder()
    .setCustomId("ticket_description")
    .setLabel("Description")
    .setPlaceholder("Describe your question or issue in detail...")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true);

  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(emailInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(accountInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(subjectInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(descriptionInput),
  );

  await interaction.showModal(modal);
}

// ─── Modal Submit ─────────────────────────────────────────────────────────────

export async function handleTicketModal(interaction: ModalSubmitInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!interaction.guild) {
    await interaction.editReply("This command can only be used in a server.");
    return;
  }

  const email = interaction.fields.getTextInputValue("ticket_email").trim();
  const accountNumber = interaction.fields.getTextInputValue("ticket_account").trim() || null;
  const subject = interaction.fields.getTextInputValue("ticket_subject").trim();
  const description = interaction.fields.getTextInputValue("ticket_description").trim();
  const ticketId = generateTicketId();
  const discordUserId = interaction.user.id;
  const discordUsername = interaction.user.tag;

  // Check if user already has an open ticket
  const existing = await db.query.ticketsTable.findFirst({
    where: and(
      eq(ticketsTable.discordUserId, discordUserId),
      eq(ticketsTable.status, "open"),
    ),
  });

  if (existing) {
    await interaction.editReply(
      `You already have an open ticket: <#${existing.channelId}>. Please use that channel or wait for it to be closed before opening a new one.`,
    );
    return;
  }

  // Create private ticket channel
  let channel: TextChannel;
  try {
    const categoryId = process.env["TICKET_CATEGORY_ID"] ?? undefined;
    logger.info({ categoryId: categoryId ?? "not set" }, "Creating ticket channel");

    channel = await interaction.guild.channels.create({
      name: `ticket-${interaction.user.username}-${ticketId.toLowerCase()}`,
      type: ChannelType.GuildText,
      parent: categoryId,
      permissionOverwrites: [
        {
          id: interaction.guild.roles.everyone.id,
          deny: [PermissionFlagsBits.ViewChannel],
        },
        {
          id: interaction.user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
          ],
        },
      ],
      topic: `Support ticket for ${discordUsername} | Ticket ID: ${ticketId}`,
    }) as TextChannel;
  } catch (err) {
    logger.error({ err }, "Failed to create ticket channel");
    await interaction.editReply(
      "Failed to create your ticket channel. Please make sure the bot has **Manage Channels** permission and try again.",
    );
    return;
  }

  // Save to DB
  await db.insert(ticketsTable).values({
    ticketId,
    discordUserId,
    discordUsername,
    channelId: channel.id,
    email,
    accountNumber,
    subject,
    description,
  });

  // Build header embed
  const headerEmbed = new EmbedBuilder()
    .setTitle(`🎫  Support Ticket — #${ticketId}`)
    .setColor(0x5865f2)
    .setDescription(
      `Welcome, <@${discordUserId}>! Our team will be with you shortly.\n\n` +
      `⚠️  **Do not share your passwords or other sensitive information in this channel.**`,
    )
    .addFields(
      { name: "IQbroker Email", value: `||${email}||`, inline: true },
      {
        name: "Account Number",
        value: accountNumber ? `||${accountNumber}||` : "N/A",
        inline: true,
      },
      { name: "Subject", value: subject, inline: false },
      { name: "Description", value: description, inline: false },
    )
    .setThumbnail(interaction.user.displayAvatarURL({ size: 128 }))
    .setFooter({ text: `Opened by ${discordUsername}  •  Ticket ID: ${ticketId}` })
    .setTimestamp();

  const closeButton = new ButtonBuilder()
    .setCustomId(`close_ticket_${channel.id}`)
    .setLabel("Close Ticket")
    .setStyle(ButtonStyle.Danger)
    .setEmoji("🔒");

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(closeButton);

  await channel.send({ embeds: [headerEmbed], components: [row] });

  // Log to webhook
  const webhook = getWebhookClient();
  if (webhook) {
    const logEmbed = new EmbedBuilder()
      .setTitle("🎫  New Support Ticket")
      .setColor(0x5865f2)
      .setThumbnail(interaction.user.displayAvatarURL({ size: 128 }))
      .addFields(
        { name: "Ticket ID", value: ticketId, inline: true },
        { name: "Channel", value: `<#${channel.id}>`, inline: true },
        { name: "Discord User", value: `<@${discordUserId}> (${discordUsername})`, inline: false },
        { name: "IQbroker Email", value: `||${email}||`, inline: true },
        { name: "Account Number", value: accountNumber ? `||${accountNumber}||` : "N/A", inline: true },
        { name: "Subject", value: subject, inline: false },
        { name: "Description", value: description, inline: false },
      )
      .setFooter({ text: "IQbroker Ticket System" })
      .setTimestamp();

    await webhook.send({ embeds: [logEmbed] });
    webhook.destroy();
  }

  logger.info({ discordUserId, ticketId, channelId: channel.id }, "Ticket created");
  await interaction.editReply(
    `Your support ticket has been created! Head to <#${channel.id}> and we'll assist you shortly.`,
  );
}

// ─── Close Ticket (button inside ticket channel) ──────────────────────────────

export async function handleCloseTicket(
  interaction: ButtonInteraction,
  channelId: string,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const ticket = await db.query.ticketsTable.findFirst({
    where: eq(ticketsTable.channelId, channelId),
  });

  if (!ticket) {
    await interaction.editReply("Could not find this ticket in the database.");
    return;
  }

  await interaction.editReply("Closing ticket and generating transcript...");

  await closeTicket(
    interaction.channel as TextChannel,
    ticket,
    interaction.user.id,
    interaction.user.tag,
  );
}

// ─── Admin close command ──────────────────────────────────────────────────────

export async function handleCloseTicketCommand(
  interaction: ChatInputCommandInteraction,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!interaction.channel) {
    await interaction.editReply("Run this inside a ticket channel.");
    return;
  }

  const ticket = await db.query.ticketsTable.findFirst({
    where: eq(ticketsTable.channelId, interaction.channelId),
  });

  if (!ticket) {
    await interaction.editReply("This channel is not a ticket channel.");
    return;
  }

  await interaction.editReply("Closing ticket and generating transcript...");

  await closeTicket(
    interaction.channel as TextChannel,
    ticket,
    interaction.user.id,
    interaction.user.tag,
  );
}
