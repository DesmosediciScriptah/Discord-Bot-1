import {
  ActionRowBuilder,
  ActivityType,
  ButtonBuilder,
  ButtonStyle,
  Client,
  GatewayIntentBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  WebhookClient,
  EmbedBuilder,
  MessageFlags,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
  type ModalSubmitInteraction,
  type Role,
  type Guild,
  type TextChannel,
} from "discord.js";
import { randomBytes } from "node:crypto";
import { db } from "@workspace/db";
import { verifiedUsersTable, pendingVerificationsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "../lib/logger";
import {
  TICKET_BTN_ID,
  TICKET_MODAL_ID,
  handleTicketPanel,
  handleTicketButton,
  handleTicketModal,
  handleCloseTicket,
  handleCloseTicketCommand,
} from "./tickets";
import {
  SAY_MODAL_ID,
  EMBED_MODAL_ID,
  SENDFILES_SLOT_COUNT,
  handleSayCommand,
  handleSayModal,
  handleEmbedCommand,
  handleEmbedModal,
  handleDiscohookCommand,
  handleDiscohookFallbackModal,
  handleSendFilesCommand,
  handleDmRoleCommand,
  resolveDiscohookUrl,
  buildEmbeds,
  type DiscohookEmbed,
} from "./announce";
import {
  lockdownGuild,
  unlockGuild,
  isLocked,
  handleMemberJoin,
  handleChannelDelete,
  handleBanAdd,
  handleMemberRemove,
  handleMemberUpdate,
  handleRoleCreate,
  handleBotAdd,
} from "./antiraid";
import {
  playMusicCommand,
  stopMusicCommand,
  handlePlayMusic,
  handleStopMusic,
} from "./music";

const UNVERIFIED_ROLE_NAME = "Unverified";
const PENDING_ROLE_NAME = "Pending Evaluation";
const VERIFIED_ROLE_NAME = "Verified";
const SMART_TRADES_ROLE_ID = "1496721887949094982";

const APPROVE_BTN_PREFIX = "approve_verify_";
const DENY_BTN_PREFIX = "deny_verify_";
export const VERIFY_BTN_ID = "verify_start_btn";
export const VERIFY_MODAL_ID = "verify_form_modal";

function generateUniqueCode(): string {
  return randomBytes(6).toString("hex").toUpperCase();
}

async function getOrCreateRole(guild: Guild, name: string, color: number): Promise<Role> {
  let role = guild.roles.cache.find((r) => r.name === name);
  if (!role) {
    role = await guild.roles.create({ name, color, reason: "IQbroker bot managed role" });
    logger.info({ guildId: guild.id, name }, "Created role");
  }
  return role;
}

function getWebhookClient(): WebhookClient | null {
  const url = process.env["DISCORD_LOG_WEBHOOK"];
  if (!url) return null;
  return new WebhookClient({ url });
}

async function logPendingVerification(
  client: Client,
  discordUserId: string,
  discordTag: string,
  avatarUrl: string,
  guildName: string,
  iqbrokerId: string,
  email: string,
) {
  const channelId = process.env["DISCORD_LOG_CHANNEL_ID"];
  if (!channelId) {
    logger.warn("DISCORD_LOG_CHANNEL_ID not set — cannot send pending verification with buttons");
    return;
  }

  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    logger.warn({ channelId }, "DISCORD_LOG_CHANNEL_ID is not a valid text channel");
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle("🕐 Pending Verification Request")
    .setColor(0xffa500)
    .setThumbnail(avatarUrl)
    .addFields(
      { name: "Discord User", value: `<@${discordUserId}> (${discordTag})`, inline: false },
      { name: "Discord ID", value: discordUserId, inline: true },
      { name: "Server", value: guildName, inline: true },
      { name: "IQbroker Account ID", value: iqbrokerId, inline: true },
      { name: "Email", value: email, inline: true },
    )
    .setFooter({ text: "IQbroker Verification System — Admin action required" })
    .setTimestamp();

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${APPROVE_BTN_PREFIX}${discordUserId}`)
      .setLabel("Approve")
      .setStyle(ButtonStyle.Success)
      .setEmoji("✅"),
    new ButtonBuilder()
      .setCustomId(`${DENY_BTN_PREFIX}${discordUserId}`)
      .setLabel("Deny")
      .setStyle(ButtonStyle.Danger)
      .setEmoji("❌"),
  );

  await (channel as TextChannel).send({ embeds: [embed], components: [row] });
}

async function logVerificationApproved(
  discordUserId: string,
  discordTag: string,
  avatarUrl: string,
  iqbrokerId: string,
  email: string,
  uniqueCode: string,
  approvedBy: string,
) {
  const webhook = getWebhookClient();
  if (!webhook) return;

  const embed = new EmbedBuilder()
    .setTitle("✅ Verification Approved")
    .setColor(0x57f287)
    .setThumbnail(avatarUrl)
    .addFields(
      { name: "Discord User", value: `<@${discordUserId}> (${discordTag})`, inline: false },
      { name: "Approved By", value: approvedBy, inline: true },
      { name: "IQbroker Account ID", value: iqbrokerId, inline: true },
      { name: "Email", value: email, inline: true },
      { name: "Unique Code", value: uniqueCode, inline: true },
    )
    .setFooter({ text: "IQbroker Verification System" })
    .setTimestamp();

  await webhook.send({ embeds: [embed] });
  webhook.destroy();
}

async function logVerificationDenied(
  discordUserId: string,
  discordTag: string,
  deniedBy: string,
) {
  const webhook = getWebhookClient();
  if (!webhook) return;

  const embed = new EmbedBuilder()
    .setTitle("❌ Verification Denied")
    .setColor(0xed4245)
    .addFields(
      { name: "Discord User", value: `<@${discordUserId}> (${discordTag})`, inline: false },
      { name: "Denied By", value: deniedBy, inline: true },
    )
    .setFooter({ text: "IQbroker Verification System" })
    .setTimestamp();

  await webhook.send({ embeds: [embed] });
  webhook.destroy();
}

const commands = [
  new SlashCommandBuilder()
    .setName("verify")
    .setDescription("Submit your IQbroker account for verification")
    .addStringOption((opt) =>
      opt.setName("account_id").setDescription("Your IQbroker account ID").setRequired(true),
    )
    .addStringOption((opt) =>
      opt.setName("email").setDescription("Your IQbroker registered email").setRequired(true),
    ),

  new SlashCommandBuilder()
    .setName("say")
    .setDescription("[Admin] Send a plain message as the bot in this channel")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName("embed")
    .setDescription("[Admin] Send an embed message as the bot in this channel")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName("discohook")
    .setDescription("[Admin] Send a message using a Discohook share URL")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((opt) =>
      opt.setName("url").setDescription("Discohook share URL (discohook.app/?share=...)").setRequired(true),
    )
    .addAttachmentOption((opt) =>
      opt.setName("file1").setDescription("Extra file/image to include (1 of 3)").setRequired(false),
    )
    .addAttachmentOption((opt) =>
      opt.setName("file2").setDescription("Extra file/image to include (2 of 3)").setRequired(false),
    )
    .addAttachmentOption((opt) =>
      opt.setName("file3").setDescription("Extra file/image to include (3 of 3)").setRequired(false),
    ),

  new SlashCommandBuilder()
    .setName("ticketpanel")
    .setDescription("[Admin] Post the support ticket panel in this channel")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName("closeticket")
    .setDescription("[Admin] Close and delete this ticket channel")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName("checkuser")
    .setDescription("[Admin] Check if a Discord user is verified")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption((opt) =>
      opt.setName("user").setDescription("Discord user to check").setRequired(true),
    ),

  new SlashCommandBuilder()
    .setName("unverify")
    .setDescription("[Admin] Remove verification from a Discord user")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption((opt) =>
      opt.setName("user").setDescription("Discord user to unverify").setRequired(true),
    ),

  new SlashCommandBuilder()
    .setName("verifypanel")
    .setDescription("[Admin] Post the verification panel with a button in this channel")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((opt) =>
      opt
        .setName("discohook_url")
        .setDescription("Optional Discohook share URL to use as the panel embed design")
        .setRequired(false),
    )
    .addAttachmentOption((opt) =>
      opt.setName("image1").setDescription("First image to embed (replaces attachment://unknown.png slot 1)").setRequired(false),
    )
    .addAttachmentOption((opt) =>
      opt.setName("image2").setDescription("Second image to embed (replaces attachment://unknown.png slot 2)").setRequired(false),
    ),

  (() => {
    const cmd = new SlashCommandBuilder()
      .setName("sendfiles")
      .setDescription("[Admin] Send up to 10 files directly as the bot in this channel")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addStringOption((opt) =>
        opt.setName("message").setDescription("Optional text to include with the files").setRequired(false),
      );
    for (let i = 1; i <= SENDFILES_SLOT_COUNT; i++) {
      cmd.addAttachmentOption((opt) =>
        opt.setName(`file${i}`).setDescription(`File ${i}`).setRequired(false),
      );
    }
    return cmd;
  })(),

  (() => {
    const cmd = new SlashCommandBuilder()
      .setName("dmrole")
      .setDescription("[Admin] DM all members with a specific role")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addRoleOption((opt) =>
        opt.setName("role").setDescription("Role whose members will receive the DM").setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName("message").setDescription("Message to send in the DM").setRequired(true),
      );
    for (let i = 1; i <= 3; i++) {
      cmd.addAttachmentOption((opt) =>
        opt.setName(`file${i}`).setDescription(`File/image to attach (${i} of 3)`).setRequired(false),
      );
    }
    return cmd;
  })(),

  new SlashCommandBuilder()
    .setName("lockdown")
    .setDescription("[Admin] Manually enable or disable server lockdown mode")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub.setName("on").setDescription("Lock the server — raises verification level to VERY HIGH"),
    )
    .addSubcommand((sub) =>
      sub.setName("off").setDescription("Unlock the server — restores original verification level"),
    ),

  new SlashCommandBuilder()
    .setName("status")
    .setDescription("[Admin] Manage the bot's activity status")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName("set")
        .setDescription("Set the bot's activity status")
        .addStringOption((opt) =>
          opt
            .setName("type")
            .setDescription("Activity type")
            .setRequired(true)
            .addChoices(
              { name: "Playing", value: "playing" },
              { name: "Watching", value: "watching" },
              { name: "Listening to", value: "listening" },
              { name: "Streaming", value: "streaming" },
              { name: "Competing in", value: "competing" },
            ),
        )
        .addStringOption((opt) =>
          opt.setName("text").setDescription("Activity text to display").setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName("clear").setDescription("Clear the bot's activity status"),
    ),

  playMusicCommand,
  stopMusicCommand,
];

// ─── Verify Panel ─────────────────────────────────────────────────────────────

async function handleVerifyPanel(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!interaction.guild) {
    await interaction.editReply("This command can only be used in a server.");
    return;
  }

  const channel = interaction.channel as TextChannel | null;
  if (!channel) {
    await interaction.editReply("Could not find the channel to post in.");
    return;
  }

  const discohookUrl = interaction.options.getString("discohook_url")?.trim() ?? null;
  logger.info({ userId: interaction.user.id, discohookUrl }, "handleVerifyPanel called");

  // Resolve embeds from Discohook share if a URL was provided
  let embeds: EmbedBuilder[] = [];
  let content: string | undefined;

  if (discohookUrl) {
    const payload = await resolveDiscohookUrl(discohookUrl);
    logger.info({ discohookUrl, messageCount: payload?.messages?.length ?? 0 }, "Discohook payload for verifypanel");

    if (!payload || !payload.messages?.length) {
      await interaction.editReply(
        "Could not read that Discohook URL. Check the link and try again.",
      );
      return;
    }

    const msg = payload.messages[0];
    if (msg.data.content) content = msg.data.content;

    if (msg.data.embeds?.length) {
      // Collect image URLs provided directly via slash command options
      const image1 = interaction.options.getAttachment("image1");
      const image2 = interaction.options.getAttachment("image2");
      const imageSlots = [image1?.url, image2?.url].filter(Boolean) as string[];
      let slotIndex = 0;

      // For image-only embeds whose URL is an unresolved attachment://, swap in provided image URLs
      const patchedEmbeds: DiscohookEmbed[] = msg.data.embeds.map((e) => {
        const isImageOnly = e.image?.url?.startsWith("attachment://") &&
          !e.title && !e.description && !e.footer && !e.fields?.length && !e.author && !e.url;
        if (isImageOnly && slotIndex < imageSlots.length) {
          return { ...e, image: { url: imageSlots[slotIndex++] } };
        }
        return e;
      });

      embeds = buildEmbeds(patchedEmbeds);
      logger.info(
        { rawEmbedCount: msg.data.embeds.length, builtEmbedCount: embeds.length, imageSlotsFilled: slotIndex },
        "Built embeds from Discohook",
      );
    }
  }

  // If no Discohook URL was given but images were attached, use image-only embeds (no text)
  if (embeds.length === 0 && !content && !discohookUrl) {
    const image1 = interaction.options.getAttachment("image1");
    const image2 = interaction.options.getAttachment("image2");
    const imageUrls = [image1?.url, image2?.url].filter(Boolean) as string[];

    if (imageUrls.length > 0) {
      embeds = imageUrls.map((url) => new EmbedBuilder().setImage(url));
      logger.info({ imageCount: embeds.length }, "verifypanel: image-only mode");
    }
  }

  // Only use the default text embed if nothing else was provided
  if (embeds.length === 0 && !content) {
    logger.info("verifypanel: using default embed");
    embeds = [
      new EmbedBuilder()
        .setTitle("✅ IQbroker Account Verification")
        .setDescription(
          "To gain access to this server, you need to verify your **IQbroker account**.\n\n" +
          "Click the button below and enter your **IQbroker Account ID** and **registered email address**.\n\n" +
          "An admin will review your request and approve it shortly. You'll receive a DM once it's processed.",
        )
        .setColor(0x57f287)
        .setFooter({ text: "SmartFinance Verification System" })
        .setTimestamp(),
    ];
  }

  const button = new ButtonBuilder()
    .setCustomId(VERIFY_BTN_ID)
    .setLabel("Verify My Account")
    .setStyle(ButtonStyle.Success)
    .setEmoji("✅");

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(button);

  const sendPayload: { content?: string; embeds?: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } = {
    components: [row],
  };
  if (content) sendPayload.content = content;
  if (embeds.length > 0) sendPayload.embeds = embeds;

  logger.info({ channelId: channel.id, embedCount: embeds.length, hasContent: !!content }, "Posting verifypanel");
  await channel.send(sendPayload);
  await interaction.editReply(
    discohookUrl && embeds.length > 0
      ? "Verification panel posted using your Discohook design!"
      : "Verification panel posted!",
  );
}

export async function handleVerifyButton(interaction: ButtonInteraction) {
  const modal = new ModalBuilder()
    .setCustomId(VERIFY_MODAL_ID)
    .setTitle("IQbroker Account Verification");

  const accountInput = new TextInputBuilder()
    .setCustomId("verify_account_id")
    .setLabel("IQbroker Account ID")
    .setPlaceholder("Your IQbroker account ID (e.g. 3243252)")
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  const emailInput = new TextInputBuilder()
    .setCustomId("verify_email")
    .setLabel("IQbroker Registered Email")
    .setPlaceholder("example@email.com")
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(accountInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(emailInput),
  );

  await interaction.showModal(modal);
}

// Shared core logic used by both the slash command and modal
async function processVerification(
  interaction: ChatInputCommandInteraction | ModalSubmitInteraction,
  accountId: string,
  email: string,
) {
  if (!interaction.guild) {
    await interaction.editReply("This command can only be used in a server.");
    return;
  }

  const discordUserId = interaction.user.id;
  const discordUsername = interaction.user.tag;

  const alreadyVerified = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.discordUserId, discordUserId),
  });
  if (alreadyVerified) {
    await interaction.editReply(
      "You have already been verified! If you have an issue, please contact an admin.",
    );
    return;
  }

  const alreadyPending = await db.query.pendingVerificationsTable.findFirst({
    where: eq(pendingVerificationsTable.discordUserId, discordUserId),
  });
  if (alreadyPending) {
    await interaction.editReply(
      "Your verification request is already pending admin review. Please wait for approval.",
    );
    return;
  }

  const member = interaction.member as GuildMember;
  const pendingRole = await getOrCreateRole(interaction.guild, PENDING_ROLE_NAME, 0xffa500);
  const unverifiedRole = interaction.guild.roles.cache.find((r) => r.name === UNVERIFIED_ROLE_NAME);

  await member.roles.add(pendingRole);
  if (unverifiedRole) await member.roles.remove(unverifiedRole).catch(() => {});

  await db.insert(pendingVerificationsTable).values({
    discordUserId,
    discordUsername,
    iqbrokerId: accountId,
    email,
  });

  await logPendingVerification(
    interaction.client,
    discordUserId,
    interaction.user.tag,
    interaction.user.displayAvatarURL({ size: 128 }),
    interaction.guild.name,
    accountId,
    email,
  );

  logger.info({ discordUserId, accountId }, "Verification request submitted, pending admin approval");
  await interaction.editReply(
    `Your verification request has been submitted! You have been given the **${PENDING_ROLE_NAME}** role while an admin reviews your request.\n\nYou will receive a DM once your verification is approved or denied.`,
  );
}

export async function handleVerifyModal(interaction: ModalSubmitInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const accountId = interaction.fields.getTextInputValue("verify_account_id").trim();
  const email = interaction.fields.getTextInputValue("verify_email").trim().toLowerCase();
  await processVerification(interaction, accountId, email);
}

async function handleVerify(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const accountId = interaction.options.getString("account_id", true).trim();
  const email = interaction.options.getString("email", true).trim().toLowerCase();
  await processVerification(interaction, accountId, email);
}

async function handleApproveVerify(interaction: ButtonInteraction, discordUserId: string) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const pending = await db.query.pendingVerificationsTable.findFirst({
    where: eq(pendingVerificationsTable.discordUserId, discordUserId),
  });

  if (!pending) {
    await interaction.editReply("This verification request no longer exists (already actioned).");
    return;
  }

  const guild = interaction.guild;
  if (!guild) {
    await interaction.editReply("Could not access the server.");
    return;
  }

  const member = await guild.members.fetch(discordUserId).catch(() => null);
  if (!member) {
    await db.delete(pendingVerificationsTable).where(eq(pendingVerificationsTable.discordUserId, discordUserId));
    await interaction.editReply("Could not find that member in the server. Request has been removed.");
    return;
  }

  const uniqueCode = generateUniqueCode();

  // Assign Verified + Smart Trades roles, remove Pending Evaluation
  const verifiedRole = await getOrCreateRole(guild, VERIFIED_ROLE_NAME, 0x57f287);
  const smartTradesRole = guild.roles.cache.get(SMART_TRADES_ROLE_ID);
  const pendingRole = guild.roles.cache.find((r) => r.name === PENDING_ROLE_NAME);

  const rolesToAdd = smartTradesRole ? [verifiedRole, smartTradesRole] : [verifiedRole];
  await member.roles.add(rolesToAdd);
  if (pendingRole) await member.roles.remove(pendingRole).catch(() => {});

  // Insert into verified_users
  await db.insert(verifiedUsersTable).values({
    discordUserId,
    discordUsername: pending.discordUsername,
    iqbrokerId: pending.iqbrokerId,
    email: pending.email,
    uniqueCode,
  });

  // Remove from pending
  await db.delete(pendingVerificationsTable).where(eq(pendingVerificationsTable.discordUserId, discordUserId));

  // DM the user
  try {
    await member.send(
      `**IQbroker Verification Approved!**\n\n` +
        `Your verification has been reviewed and approved by an admin.\n\n` +
        `Here is your unique verification code — keep this safe:\n\n` +
        `${uniqueCode}
\n` +
        `This code is tied to your IQbroker account and cannot be reused by anyone else.`,
    );
  } catch {
    logger.warn({ discordUserId }, "Could not DM user after approval — DMs may be disabled");
  }

  // Delete the original pending message and post the result embed in the same channel
  const approvedEmbed = new EmbedBuilder()
    .setTitle("✅ Verification Approved")
    .setColor(0x57f287)
    .setThumbnail(member.user.displayAvatarURL({ size: 128 }))
    .addFields(
      { name: "Discord User", value: `<@${discordUserId}> (${pending.discordUsername})`, inline: false },
      { name: "Approved By", value: `<@${interaction.user.id}> (${interaction.user.tag})`, inline: true },
      { name: "IQbroker Account ID", value: pending.iqbrokerId, inline: true },
      { name: "Email", value: pending.email, inline: true },
      { name: "Unique Code", value: uniqueCode, inline: true },
    )
    .setFooter({ text: "IQbroker Verification System" })
    .setTimestamp();

  try {
    await interaction.message.delete();
  } catch {
    logger.warn({ discordUserId }, "Could not delete original pending verification message");
  }

  try {
    await interaction.message.channel.send({ embeds: [approvedEmbed] });
  } catch {
    logger.warn({ discordUserId }, "Could not send approval result embed to log channel");
  }

  logger.info({ discordUserId, approvedBy: interaction.user.id }, "Verification approved");
  await interaction.editReply(`<@${discordUserId}> has been approved and verified!`);
}

async function handleDenyVerify(interaction: ButtonInteraction, discordUserId: string) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const pending = await db.query.pendingVerificationsTable.findFirst({
    where: eq(pendingVerificationsTable.discordUserId, discordUserId),
  });

  if (!pending) {
    await interaction.editReply("This verification request no longer exists (already actioned).");
    return;
  }

  const guild = interaction.guild;

  // Remove Pending Evaluation role, restore Unverified
  if (guild) {
    const member = await guild.members.fetch(discordUserId).catch(() => null);
    if (member) {
      const pendingRole = guild.roles.cache.find((r) => r.name === PENDING_ROLE_NAME);
      if (pendingRole) await member.roles.remove(pendingRole).catch(() => {});
      const unverifiedRole = await getOrCreateRole(guild, UNVERIFIED_ROLE_NAME, 0x99aab5);
      await member.roles.add(unverifiedRole).catch(() => {});

      // DM the user
      try {
        await member.send(
          `**IQbroker Verification Denied**\n\n` +
            `Unfortunately, your verification request has been reviewed and denied by an admin.\n\n` +
            `If you believe this is a mistake, please open a support ticket.`,
        );
      } catch {
        logger.warn({ discordUserId }, "Could not DM user after denial — DMs may be disabled");
      }
    }
  }

  // Remove from pending
  await db.delete(pendingVerificationsTable).where(eq(pendingVerificationsTable.discordUserId, discordUserId));

  // Delete the original pending message and post the result embed in the same channel
  const deniedEmbed = new EmbedBuilder()
    .setTitle("❌ Verification Denied")
    .setColor(0xed4245)
    .addFields(
      { name: "Discord User", value: `<@${discordUserId}> (${pending.discordUsername})`, inline: false },
      { name: "Denied By", value: `<@${interaction.user.id}> (${interaction.user.tag})`, inline: true },
      { name: "IQbroker Account ID", value: pending.iqbrokerId, inline: true },
      { name: "Email", value: pending.email, inline: true },
    )
    .setFooter({ text: "IQbroker Verification System" })
    .setTimestamp();

  try {
    await interaction.message.delete();
  } catch {
    logger.warn({ discordUserId }, "Could not delete original pending verification message");
  }

  try {
    await interaction.message.channel.send({ embeds: [deniedEmbed] });
  } catch {
    logger.warn({ discordUserId }, "Could not send denial result embed to log channel");
  }

  logger.info({ discordUserId, deniedBy: interaction.user.id }, "Verification denied");
  await interaction.editReply(`<@${discordUserId}>'s verification request has been denied.`);
}

async function handleCheckUser(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const targetUser = interaction.options.getUser("user", true);

  const verified = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.discordUserId, targetUser.id),
  });

  if (verified) {
    await interaction.editReply(
      `<@${targetUser.id}> is **verified**.\n` +
        `IQbroker ID: \`${verified.iqbrokerId}\`\n` +
        `Email: \`${verified.email}\`\n` +
        `Unique Code: \`${verified.uniqueCode}\`\n` +
        `Verified at: <t:${Math.floor(verified.verifiedAt.getTime() / 1000)}:F>`,
    );
    return;
  }

  const pending = await db.query.pendingVerificationsTable.findFirst({
    where: eq(pendingVerificationsTable.discordUserId, targetUser.id),
  });

  if (pending) {
    await interaction.editReply(
      `<@${targetUser.id}> has a **pending verification** request.\n` +
        `IQbroker ID: \`${pending.iqbrokerId}\`\n` +
        `Email: \`${pending.email}\`\n` +
        `Submitted: <t:${Math.floor(pending.submittedAt.getTime() / 1000)}:F>`,
    );
    return;
  }

  await interaction.editReply(`<@${targetUser.id}> is **not verified** and has no pending request.`);
}

async function handleUnverify(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const targetUser = interaction.options.getUser("user", true);

  const verified = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.discordUserId, targetUser.id),
  });

  if (verified) {
    await db.delete(verifiedUsersTable).where(eq(verifiedUsersTable.discordUserId, targetUser.id));

    if (interaction.guild) {
      const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
      if (member) {
        const verifiedRole = interaction.guild.roles.cache.find((r) => r.name === VERIFIED_ROLE_NAME);
        const smartTradesRole = interaction.guild.roles.cache.get(SMART_TRADES_ROLE_ID);
        const unverifiedRole = await getOrCreateRole(interaction.guild, UNVERIFIED_ROLE_NAME, 0x99aab5);

        const rolesToRemove = [verifiedRole, smartTradesRole].filter(Boolean);
        for (const role of rolesToRemove) {
          await member.roles.remove(role!).catch(() => {});
        }
        await member.roles.add(unverifiedRole).catch(() => {});
      }
    }

    logger.info({ targetUserId: targetUser.id }, "User unverified");
    await interaction.editReply(
      `<@${targetUser.id}> has been unverified — **${VERIFIED_ROLE_NAME}** and **Smart Traders** roles removed, **${UNVERIFIED_ROLE_NAME}** role applied.`,
    );
    return;
  }

  // Also allow removing pending requests
  const pending = await db.query.pendingVerificationsTable.findFirst({
    where: eq(pendingVerificationsTable.discordUserId, targetUser.id),
  });

  if (pending) {
    await db.delete(pendingVerificationsTable).where(eq(pendingVerificationsTable.discordUserId, targetUser.id));

    if (interaction.guild) {
      const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
      if (member) {
        const pendingRole = interaction.guild.roles.cache.find((r) => r.name === PENDING_ROLE_NAME);
        if (pendingRole) await member.roles.remove(pendingRole).catch(() => {});
      }
    }

    await interaction.editReply(
      `<@${targetUser.id}>'s pending verification request has been removed and their **${PENDING_ROLE_NAME}** role has been removed.`,
    );
    return;
  }

  await interaction.editReply(`<@${targetUser.id}> is not verified, nothing to remove.`);
}

// ─── Lockdown Command ──────────────────────────────────────────────────────────

async function handleLockdownCommand(interaction: ChatInputCommandInteraction, client: Client) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!interaction.guild) {
    await interaction.editReply("This command can only be used in a server.");
    return;
  }

  const sub = interaction.options.getSubcommand();

  if (sub === "on") {
    if (isLocked(interaction.guild.id)) {
      await interaction.editReply("⚠️ The server is already in lockdown mode.");
      return;
    }
    const success = await lockdownGuild(client, interaction.guild.id, `Manual lockdown by ${interaction.user.tag}`);
    await interaction.editReply(
      success
        ? "🔒 **Server locked down.** Verification level raised to VERY HIGH. Auto-unlocks in 5 minutes."
        : "❌ Failed to lock down the server. Make sure the bot has **Manage Server** permission.",
    );
    return;
  }

  if (sub === "off") {
    if (!isLocked(interaction.guild.id)) {
      await interaction.editReply("⚠️ The server is not currently in lockdown.");
      return;
    }
    const success = await unlockGuild(client, interaction.guild.id, `Manual unlock by ${interaction.user.tag}`);
    await interaction.editReply(
      success
        ? "🔓 **Server unlocked.** Verification level restored."
        : "❌ Failed to unlock the server.",
    );
    return;
  }
}

// ─── Status Command ────────────────────────────────────────────────────────────

const ACTIVITY_TYPE_MAP: Record<string, ActivityType> = {
  playing: ActivityType.Playing,
  watching: ActivityType.Watching,
  listening: ActivityType.Listening,
  streaming: ActivityType.Streaming,
  competing: ActivityType.Competing,
};

async function handleStatusCommand(interaction: ChatInputCommandInteraction, client: Client) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const sub = interaction.options.getSubcommand();

  if (sub === "set") {
    const typeKey = interaction.options.getString("type", true);
    const text = interaction.options.getString("text", true);
    const activityType = ACTIVITY_TYPE_MAP[typeKey] ?? ActivityType.Playing;

    client.user?.setPresence({
      activities: [{ name: text, type: activityType }],
      status: "online",
    });

    const label = typeKey.charAt(0).toUpperCase() + typeKey.slice(1);
    await interaction.editReply(`✅ Bot status set to **${label}** \`${text}\``);
    logger.info({ typeKey, text }, "Bot status updated");
    return;
  }

  if (sub === "clear") {
    client.user?.setPresence({ activities: [], status: "online" });
    await interaction.editReply("✅ Bot status cleared.");
    logger.info("Bot status cleared");
    return;
  }
}

export async function startBot() {
  const token = process.env["DISCORD_BOT_TOKEN"];
  if (!token) {
    logger.warn("DISCORD_BOT_TOKEN not set — Discord bot will not start");
    return;
  }

  const clientIdRaw = token.split(".")[0];
  if (!clientIdRaw) {
    logger.error("Invalid bot token format");
    return;
  }

  let clientId: string;
  try {
    clientId = Buffer.from(clientIdRaw, "base64").toString("utf-8");
  } catch {
    logger.error("Could not decode client ID from token");
    return;
  }

  const rest = new REST({ version: "10" }).setToken(token);

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildModeration, // for mass-ban detection
      GatewayIntentBits.GuildMembers,   // privileged — Server Members Intent enabled in Developer Portal
      GatewayIntentBits.GuildVoiceStates, // for voice channel support
    ],
  });

  client.on("clientReady", async () => {
    logger.info({ tag: client.user?.tag }, "IQbroker Discord bot is ready");

    // Register commands per-guild for instant availability (no propagation delay)
    const commandBody = commands.map((cmd) => cmd.toJSON());
    for (const guild of client.guilds.cache.values()) {
      try {
        await rest.put(Routes.applicationGuildCommands(clientId, guild.id), { body: commandBody });
        logger.info({ guildId: guild.id, guildName: guild.name }, "Slash commands registered for guild");
      } catch (err) {
        logger.error({ err, guildId: guild.id }, "Failed to register slash commands for guild");
      }
    }
  });

  // New member join: assign Unverified role + anti-raid tracking
  client.on("guildMemberAdd", (member) => {
    if (member.user.bot) {
      handleBotAdd(client, member as import("discord.js").GuildMember).catch((err) =>
        logger.error({ err }, "handleBotAdd failed"),
      );
      return;
    }

    // Anti-raid join tracking
    handleMemberJoin(client, member);

    // Assign Unverified role to all new human members
    getOrCreateRole(member.guild, UNVERIFIED_ROLE_NAME, 0x99aab5)
      .then((role) => member.roles.add(role))
      .catch((err) => logger.error({ err, userId: member.id }, "Failed to assign Unverified role on join"));
  });

  // Anti-raid: unauthorized role creation (Guilds intent — active now)
  client.on("roleCreate", (role) => {
    handleRoleCreate(client, role).catch((err) =>
      logger.error({ err }, "handleRoleCreate failed"),
    );
  });

  // Anti-raid: mass channel deletion (Guilds intent — active now)
  client.on("channelDelete", (channel) => {
    handleChannelDelete(client, channel).catch((err) =>
      logger.error({ err }, "handleChannelDelete failed"),
    );
  });

  // Anti-raid: mass ban (GuildModeration intent — active now)
  client.on("guildBanAdd", (ban) => {
    handleBanAdd(client, ban).catch((err) =>
      logger.error({ err }, "handleBanAdd failed"),
    );
  });

  // Anti-raid: mass kick (requires GuildMembers privileged intent)
  client.on("guildMemberRemove", (member) => {
    handleMemberRemove(client, member).catch((err) =>
      logger.error({ err }, "handleMemberRemove failed"),
    );
  });

  // Anti-raid: mass role removal (requires GuildMembers privileged intent)
  client.on("guildMemberUpdate", (oldMember, newMember) => {
    handleMemberUpdate(client, oldMember, newMember).catch((err) =>
      logger.error({ err }, "handleMemberUpdate failed"),
    );
  });

  client.on("interactionCreate", async (interaction) => {
    try {
      // Slash commands
      if (interaction.isChatInputCommand()) {
        switch (interaction.commandName) {
          case "verify":
            await handleVerify(interaction);
            break;
          case "say":
            await handleSayCommand(interaction);
            break;
          case "embed":
            await handleEmbedCommand(interaction);
            break;
          case "discohook":
            await handleDiscohookCommand(interaction);
            break;
          case "ticketpanel":
            await handleTicketPanel(interaction);
            break;
          case "closeticket":
            await handleCloseTicketCommand(interaction);
            break;
          case "checkuser":
            await handleCheckUser(interaction);
            break;
          case "unverify":
            await handleUnverify(interaction);
            break;
          case "verifypanel":
            await handleVerifyPanel(interaction);
            break;
          case "sendfiles":
            await handleSendFilesCommand(interaction);
            break;
          case "dmrole":
            await handleDmRoleCommand(interaction);
            break;
          case "lockdown":
            await handleLockdownCommand(interaction, client);
            break;
          case "status":
            await handleStatusCommand(interaction, client);
            break;
          case "playmusic":
            await handlePlayMusic(interaction);
            break;
          case "stopmusic":
            await handleStopMusic(interaction);
            break;
        }
        return;
      }

      // Button interactions
      if (interaction.isButton()) {
        if (interaction.customId === VERIFY_BTN_ID) {
          await handleVerifyButton(interaction);
          return;
        }
        if (interaction.customId === TICKET_BTN_ID) {
          await handleTicketButton(interaction);
          return;
        }
        if (interaction.customId.startsWith("close_ticket_")) {
          const channelId = interaction.customId.replace("close_ticket_", "");
          await handleCloseTicket(interaction, channelId);
          return;
        }
        if (interaction.customId.startsWith(APPROVE_BTN_PREFIX)) {
          const userId = interaction.customId.slice(APPROVE_BTN_PREFIX.length);
          await handleApproveVerify(interaction, userId);
          return;
        }
        if (interaction.customId.startsWith(DENY_BTN_PREFIX)) {
          const userId = interaction.customId.slice(DENY_BTN_PREFIX.length);
          await handleDenyVerify(interaction, userId);
          return;
        }
      }

      // Modal submissions
      if (interaction.isModalSubmit()) {
        if (interaction.customId === VERIFY_MODAL_ID) {
          await handleVerifyModal(interaction);
          return;
        }
        if (interaction.customId === TICKET_MODAL_ID) {
          await handleTicketModal(interaction);
          return;
        }
        if (interaction.customId === SAY_MODAL_ID) {
          await handleSayModal(interaction);
          return;
        }
        if (interaction.customId === EMBED_MODAL_ID) {
          await handleEmbedModal(interaction);
          return;
        }
        if (interaction.customId === "discohook_modal_fallback") {
          await handleDiscohookFallbackModal(interaction);
          return;
        }
      }
    } catch (err) {
      logger.error({ err }, "Error handling interaction");
      const reply = { content: "An error occurred. Please try again.", flags: MessageFlags.Ephemeral };
      try {
        if (
          (interaction.isCommand() || interaction.isButton() || interaction.isModalSubmit()) &&
          (interaction.deferred || interaction.replied)
        ) {
          await (interaction as ChatInputCommandInteraction).editReply(reply);
        } else if (interaction.isRepliable()) {
          await interaction.reply(reply);
        }
      } catch {
        // ignore
      }
    }
  });

  await client.login(token);
}
