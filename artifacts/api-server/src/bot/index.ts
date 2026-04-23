import {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  WebhookClient,
  EmbedBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type Role,
  type Guild,
} from "discord.js";
import { randomBytes } from "node:crypto";
import { db } from "@workspace/db";
import { verifiedUsersTable } from "@workspace/db";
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

function generateUniqueCode(): string {
  return randomBytes(6).toString("hex").toUpperCase();
}

async function getOrCreateVerifiedRole(guild: Guild): Promise<Role> {
  let role = guild.roles.cache.find((r) => r.name === VERIFIED_ROLE_NAME);
  if (!role) {
    role = await guild.roles.create({
      name: VERIFIED_ROLE_NAME,
      color: 0x57f287,
      reason: "IQbroker verification role",
    });
    logger.info({ guildId: guild.id }, "Created Verified role");
  }
  return role;
}

function getWebhookClient(): WebhookClient | null {
  const url = process.env["DISCORD_LOG_WEBHOOK"];
  if (!url) return null;
  return new WebhookClient({ url });
}

async function logVerification(
  interaction: ChatInputCommandInteraction,
  iqbrokerId: string,
  email: string,
  uniqueCode: string,
  alreadyVerified: boolean,
) {
  const webhook = getWebhookClient();
  if (!webhook) {
    logger.warn("DISCORD_LOG_WEBHOOK not set, skipping log");
    return;
  }

  const color = alreadyVerified ? 0xffa500 : 0x57f287;
  const title = alreadyVerified
    ? "⚠️ Duplicate Verification Attempt"
    : "✅ New Verification";

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setColor(color)
    .setThumbnail(interaction.user.displayAvatarURL({ size: 128 }))
    .addFields(
      {
        name: "Discord User",
        value: `<@${interaction.user.id}> (${interaction.user.tag})`,
        inline: false,
      },
      { name: "Discord ID", value: interaction.user.id, inline: true },
      { name: "Server", value: interaction.guild?.name ?? "Unknown", inline: true },
      { name: "IQbroker Account ID", value: `||${iqbrokerId}||`, inline: true },
      { name: "Email", value: `||${email}||`, inline: true },
      { name: "Unique Code", value: `||${uniqueCode}||`, inline: true },
    )
    .setFooter({ text: "IQbroker Verification System" })
    .setTimestamp();

  await webhook.send({ embeds: [embed] });
  webhook.destroy();
}

const commands = [
  new SlashCommandBuilder()
    .setName("verify")
    .setDescription("Verify your IQbroker account to get the Verified role")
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

  const existing = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.discordUserId, discordUserId),
  });

  if (existing) {
    await logVerification(interaction, accountId, email, existing.uniqueCode, true);
    await interaction.editReply(
      "You have already been verified! If you have an issue, please contact an admin.",
    );
    return;
  }

  const uniqueCode = generateUniqueCode();
  const member = interaction.member as GuildMember;
  const role = await getOrCreateVerifiedRole(interaction.guild);
  const smartTradesRole = interaction.guild.roles.cache.get("1496721887949094982");
  const rolesToAdd = smartTradesRole ? [role, smartTradesRole] : [role];
  await member.roles.add(rolesToAdd);

  await db.insert(verifiedUsersTable).values({
    discordUserId,
    discordUsername,
    iqbrokerId: accountId,
    email,
    uniqueCode,
  });

  await logVerification(interaction, accountId, email, uniqueCode, false);

  try {
    await interaction.user.send(
      `**IQbroker Verification Successful!**\n\n` +
        `Here is your unique verification code — keep this safe:\n\n` +
        `\`\`\`${uniqueCode}\`\`\`\n` +
        `This code is tied to your IQbroker account and cannot be reused by anyone else.`,
    );
  } catch {
    logger.warn({ discordUserId }, "Could not DM user — DMs may be disabled");
  }

  logger.info({ discordUserId, accountId }, "User verified successfully");
  await interaction.editReply(
    `You have been successfully verified! The **${VERIFIED_ROLE_NAME}** role has been assigned to you.\n\n` +
      `Your unique code has been sent to your DMs. If you did not receive it, please enable DMs from server members and contact an admin.`,
  );
}

async function handleCheckUser(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });

  const targetUser = interaction.options.getUser("user", true);
  const verified = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.discordUserId, targetUser.id),
  });

  if (!verified) {
    await interaction.editReply(`<@${targetUser.id}> is **not verified**.`);
    return;
  }

  await interaction.editReply(
    `<@${targetUser.id}> is **verified**.\n` +
      `IQbroker ID: \`${verified.iqbrokerId}\`\n` +
      `Email: \`${verified.email}\`\n` +
      `Unique Code: \`${verified.uniqueCode}\`\n` +
      `Verified at: <t:${Math.floor(verified.verifiedAt.getTime() / 1000)}:F>`,
  );
}

async function handleUnverify(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });

  const targetUser = interaction.options.getUser("user", true);
  const verified = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.discordUserId, targetUser.id),
  });

  if (!verified) {
    await interaction.editReply(`<@${targetUser.id}> is not verified, nothing to remove.`);
    return;
  }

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
