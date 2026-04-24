import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  WebhookClient,
  EmbedBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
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
  DISCOHOOK_MODAL_ID,
  handleSayCommand,
  handleSayModal,
  handleEmbedCommand,
  handleEmbedModal,
  handleDiscohookCommand,
  handleDiscohookModal,
} from "./announce";

const VERIFIED_ROLE_NAME = "Verified";
const PENDING_ROLE_NAME = "Pending Evaluation";
const SMART_TRADES_ROLE_ID = "1496721887949094982";

const APPROVE_BTN_PREFIX = "approve_verify_";
const DENY_BTN_PREFIX = "deny_verify_";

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
      { name: "IQbroker Account ID", value: `||${iqbrokerId}||`, inline: true },
      { name: "Email", value: `||${email}||`, inline: true },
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
      { name: "IQbroker Account ID", value: `||${iqbrokerId}||`, inline: true },
      { name: "Email", value: `||${email}||`, inline: true },
      { name: "Unique Code", value: `||${uniqueCode}||`, inline: true },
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
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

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
];

async function handleVerify(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });

  if (!interaction.guild) {
    await interaction.editReply("This command can only be used in a server.");
    return;
  }

  const accountId = interaction.options.getString("account_id", true).trim();
  const email = interaction.options.getString("email", true).trim().toLowerCase();
  const discordUserId = interaction.user.id;
  const discordUsername = interaction.user.tag;

  // Check already fully verified
  const alreadyVerified = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.discordUserId, discordUserId),
  });
  if (alreadyVerified) {
    await interaction.editReply(
      "You have already been verified! If you have an issue, please contact an admin.",
    );
    return;
  }

  // Check already pending
  const alreadyPending = await db.query.pendingVerificationsTable.findFirst({
    where: eq(pendingVerificationsTable.discordUserId, discordUserId),
  });
  if (alreadyPending) {
    await interaction.editReply(
      "Your verification request is already pending admin review. Please wait for approval.",
    );
    return;
  }

  // Assign Pending Evaluation role
  const member = interaction.member as GuildMember;
  const pendingRole = await getOrCreateRole(interaction.guild, PENDING_ROLE_NAME, 0xffa500);
  await member.roles.add(pendingRole);

  // Store in DB
  await db.insert(pendingVerificationsTable).values({
    discordUserId,
    discordUsername,
    iqbrokerId: accountId,
    email,
  });

  // Send pending notice to log channel with Approve/Deny buttons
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

async function handleApproveVerify(interaction: ButtonInteraction, discordUserId: string) {
  await interaction.deferReply({ ephemeral: true });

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

  // Log approval to webhook
  await logVerificationApproved(
    discordUserId,
    pending.discordUsername,
    member.user.displayAvatarURL({ size: 128 }),
    pending.iqbrokerId,
    pending.email,
    uniqueCode,
    `<@${interaction.user.id}> (${interaction.user.tag})`,
  );

  // DM the user
  try {
    await member.send(
      `**IQbroker Verification Approved!**\n\n` +
        `Your verification has been reviewed and approved by an admin.\n\n` +
        `Here is your unique verification code — keep this safe:\n\n` +
        `||${uniqueCode}||\n\n` +
        `This code is tied to your IQbroker account and cannot be reused by anyone else.`,
    );
  } catch {
    logger.warn({ discordUserId }, "Could not DM user after approval — DMs may be disabled");
  }

  logger.info({ discordUserId, approvedBy: interaction.user.id }, "Verification approved");
  await interaction.editReply(`<@${discordUserId}> has been approved and verified!`);

  // Update the original webhook message to disable buttons
  try {
    await interaction.message.edit({ components: [] });
  } catch {
    // ignore if webhook message can't be edited
  }
}

async function handleDenyVerify(interaction: ButtonInteraction, discordUserId: string) {
  await interaction.deferReply({ ephemeral: true });

  const pending = await db.query.pendingVerificationsTable.findFirst({
    where: eq(pendingVerificationsTable.discordUserId, discordUserId),
  });

  if (!pending) {
    await interaction.editReply("This verification request no longer exists (already actioned).");
    return;
  }

  const guild = interaction.guild;

  // Remove Pending Evaluation role
  if (guild) {
    const member = await guild.members.fetch(discordUserId).catch(() => null);
    if (member) {
      const pendingRole = guild.roles.cache.find((r) => r.name === PENDING_ROLE_NAME);
      if (pendingRole) await member.roles.remove(pendingRole).catch(() => {});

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

  // Log denial to webhook
  await logVerificationDenied(
    discordUserId,
    pending.discordUsername,
    `<@${interaction.user.id}> (${interaction.user.tag})`,
  );

  logger.info({ discordUserId, deniedBy: interaction.user.id }, "Verification denied");
  await interaction.editReply(`<@${discordUserId}>'s verification request has been denied.`);

  // Disable buttons on original webhook message
  try {
    await interaction.message.edit({ components: [] });
  } catch {
    // ignore
  }
}

async function handleCheckUser(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });

  const targetUser = interaction.options.getUser("user", true);

  const verified = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.discordUserId, targetUser.id),
  });

  if (verified) {
    await interaction.editReply(
      `<@${targetUser.id}> is **verified**.\n` +
        `IQbroker ID: \`${verified.iqbrokerId}\`\n` +
        `Email: \`${verified.email}\`\n` +
        `Unique Code: ||${verified.uniqueCode}||\n` +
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
  await interaction.deferReply({ ephemeral: true });

  const targetUser = interaction.options.getUser("user", true);

  const verified = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.discordUserId, targetUser.id),
  });

  if (verified) {
    await db.delete(verifiedUsersTable).where(eq(verifiedUsersTable.discordUserId, targetUser.id));

    if (interaction.guild) {
      const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
      if (member) {
        const role = interaction.guild.roles.cache.find((r) => r.name === VERIFIED_ROLE_NAME);
        if (role) await member.roles.remove(role).catch(() => {});
      }
    }

    logger.info({ targetUserId: targetUser.id }, "User unverified");
    await interaction.editReply(
      `<@${targetUser.id}> has been unverified and their **${VERIFIED_ROLE_NAME}** role has been removed.`,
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
  try {
    logger.info("Registering Discord slash commands...");
    await rest.put(Routes.applicationCommands(clientId), {
      body: commands.map((cmd) => cmd.toJSON()),
    });
    logger.info("Discord slash commands registered");
  } catch (err) {
    logger.error({ err }, "Failed to register slash commands");
  }

  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
  });

  client.on("clientReady", () => {
    logger.info({ tag: client.user?.tag }, "IQbroker Discord bot is ready");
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
        }
        return;
      }

      // Button interactions
      if (interaction.isButton()) {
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
        if (interaction.customId === DISCOHOOK_MODAL_ID) {
          await handleDiscohookModal(interaction);
          return;
        }
      }
    } catch (err) {
      logger.error({ err }, "Error handling interaction");
      const reply = { content: "An error occurred. Please try again.", ephemeral: true };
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
