import { pgTable, text, serial, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const verifiedUsersTable = pgTable("verified_users", {
  id: serial("id").primaryKey(),
  discordUserId: text("discord_user_id").notNull().unique(),
  discordUsername: text("discord_username").notNull(),
  iqbrokerId: text("iqbroker_id").notNull().unique(),
  email: text("email").notNull(),
  uniqueCode: text("unique_code").notNull().unique(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }).defaultNow().notNull(),
});

export const insertVerifiedUserSchema = createInsertSchema(verifiedUsersTable).omit({
  id: true,
  verifiedAt: true,
});
export type InsertVerifiedUser = z.infer<typeof insertVerifiedUserSchema>;
export type VerifiedUser = typeof verifiedUsersTable.$inferSelect;
