import { pgTable, text, serial, timestamp } from "drizzle-orm/pg-core";

export const pendingVerificationsTable = pgTable("pending_verifications", {
  id: serial("id").primaryKey(),
  discordUserId: text("discord_user_id").notNull().unique(),
  discordUsername: text("discord_username").notNull(),
  iqbrokerId: text("iqbroker_id").notNull(),
  email: text("email").notNull(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).defaultNow().notNull(),
});

export type PendingVerification = typeof pendingVerificationsTable.$inferSelect;
