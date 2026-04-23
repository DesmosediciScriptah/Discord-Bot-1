import {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type GuildMember,
  type Role,
  type Guild,
} from "discord.js";
import { db } from "@workspace/db";
import {
  approvedAccountsTable,
  verifiedUsersTable,
} from "@workspace/db";
import { eq, and } from "drizzle-orm";
import { logger } from "../lib/logger";

const VERIFIED_ROLE_NAME = "Verified";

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

const commands = [
  new SlashCommandBuilder()
    .setName("verify")
    .setDescription("Verify your IQbroker account to get the Verified role")
    .addStringOption((opt) =>
      opt
        .setName("account_id")
        .setDescription("Your IQbroker account ID")
        .setRequired(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("email")
        .setDescription("Your IQbroker registered email")
        .setRequired(true),
    ),

  new SlashCommandBuilder()
    .setName("addaccount")
    .setDescription("[Admin] Add an approved IQbroker account")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((opt) =>
      opt
        .setName("account_id")
        .setDescription("IQbroker account ID")
        .setRequired(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("email")
        .setDescription("IQbroker registered email")
        .setRequired(true),
    ),

  new SlashCommandBuilder()
    .setName("removeaccount")
    .setDescription("[Admin] Remove an approved IQbroker account")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((opt) =>
      opt
        .setName("account_id")
        .setDescription("IQbroker account ID to remove")
        .setRequired(true),
    ),

  new SlashCommandBuilder()
    .setName("checkuser")
    .setDescription("[Admin] Check if a Discord user is verified")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption((opt) =>
      opt
        .setName("user")
        .setDescription("Discord user to check")
        .setRequired(true),
    ),

  new SlashCommandBuilder()
    .setName("unverify")
    .setDescription("[Admin] Remove verification from a Discord user")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption((opt) =>
      opt
        .setName("user")
        .setDescription("Discord user to unverify")
        .setRequired(true),
    ),
];

async function handleVerify(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });

  if (!interaction.guild) {
    await interaction.editReply("This command can only be used in a server.");
    return;
  }

  const accountId = interaction.options.getString("account_id", true).trim();
  const email = interaction.options
    .getString("email", true)
    .trim()
    .toLowerCase();
  const discordUserId = interaction.user.id;
  const discordUsername = interaction.user.tag;

  const existing = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.discordUserId, discordUserId),
  });

  if (existing) {
    await interaction.editReply(
      "You are already verified! If you have an issue, contact an admin.",
    );
    return;
  }

  const approved = await db.query.approvedAccountsTable.findFirst({
    where: and(
      eq(approvedAccountsTable.iqbrokerId, accountId),
      eq(approvedAccountsTable.email, email),
    ),
  });

  if (!approved) {
    await interaction.editReply(
      "No matching IQbroker account found. Please double-check your account ID and email, or contact an admin if you need help.",
    );
    return;
  }

  const accountUsed = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.iqbrokerId, accountId),
  });

  if (accountUsed) {
    await interaction.editReply(
      "This IQbroker account has already been used for verification. Contact an admin if you believe this is an error.",
    );
    return;
  }

  const member = interaction.member as GuildMember;
  const role = await getOrCreateVerifiedRole(interaction.guild);
  await member.roles.add(role);

  await db.insert(verifiedUsersTable).values({
    discordUserId,
    discordUsername,
    iqbrokerId: accountId,
    email,
  });

  logger.info({ discordUserId, accountId }, "User verified successfully");
  await interaction.editReply(
    `You have been successfully verified as an IQbroker member! The **${VERIFIED_ROLE_NAME}** role has been assigned to you.`,
  );
}

async function handleAddAccount(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });

  const accountId = interaction.options.getString("account_id", true).trim();
  const email = interaction.options
    .getString("email", true)
    .trim()
    .toLowerCase();

  const existing = await db.query.approvedAccountsTable.findFirst({
    where: eq(approvedAccountsTable.iqbrokerId, accountId),
  });

  if (existing) {
    await interaction.editReply(
      `Account ID \`${accountId}\` already exists in the approved list.`,
    );
    return;
  }

  await db.insert(approvedAccountsTable).values({
    iqbrokerId: accountId,
    email,
    addedByDiscordId: interaction.user.id,
  });

  logger.info(
    { accountId, addedBy: interaction.user.id },
    "Approved account added",
  );
  await interaction.editReply(
    `Account \`${accountId}\` (${email}) has been added to the approved list. Users can now verify with these credentials.`,
  );
}

async function handleRemoveAccount(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });

  const accountId = interaction.options.getString("account_id", true).trim();

  const result = await db
    .delete(approvedAccountsTable)
    .where(eq(approvedAccountsTable.iqbrokerId, accountId));

  if (result.rowCount === 0) {
    await interaction.editReply(
      `Account ID \`${accountId}\` was not found in the approved list.`,
    );
    return;
  }

  logger.info({ accountId }, "Approved account removed");
  await interaction.editReply(
    `Account \`${accountId}\` has been removed from the approved list.`,
  );
}

async function handleCheckUser(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });

  const targetUser = interaction.options.getUser("user", true);
  const verified = await db.query.verifiedUsersTable.findFirst({
    where: eq(verifiedUsersTable.discordUserId, targetUser.id),
  });

  if (!verified) {
    await interaction.editReply(
      `<@${targetUser.id}> is **not verified**.`,
    );
    return;
  }

  await interaction.editReply(
    `<@${targetUser.id}> is **verified**.\n` +
      `IQbroker ID: \`${verified.iqbrokerId}\`\n` +
      `Email: \`${verified.email}\`\n` +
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
    await interaction.editReply(
      `<@${targetUser.id}> is not verified, nothing to remove.`,
    );
    return;
  }

  await db
    .delete(verifiedUsersTable)
    .where(eq(verifiedUsersTable.discordUserId, targetUser.id));

  if (interaction.guild) {
    const member = await interaction.guild.members
      .fetch(targetUser.id)
      .catch(() => null);
    if (member) {
      const role = interaction.guild.roles.cache.find(
        (r) => r.name === VERIFIED_ROLE_NAME,
      );
      if (role) {
        await member.roles.remove(role).catch(() => {});
      }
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
    if (!interaction.isChatInputCommand()) return;

    try {
      switch (interaction.commandName) {
        case "verify":
          await handleVerify(interaction);
          break;
        case "addaccount":
          await handleAddAccount(interaction);
          break;
        case "removeaccount":
          await handleRemoveAccount(interaction);
          break;
        case "checkuser":
          await handleCheckUser(interaction);
          break;
        case "unverify":
          await handleUnverify(interaction);
          break;
      }
    } catch (err) {
      logger.error(
        { err, command: interaction.commandName },
        "Error handling Discord command",
      );
      const reply = {
        content: "An error occurred while processing your request.",
        ephemeral: true,
      };
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(reply).catch(() => {});
      } else {
        await interaction.reply(reply).catch(() => {});
      }
    }
  });

  await client.login(token);
}
