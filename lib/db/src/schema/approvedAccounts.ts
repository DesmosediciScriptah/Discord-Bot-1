import { pgTable, text, serial, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const approvedAccountsTable = pgTable("approved_accounts", {
  id: serial("id").primaryKey(),
  iqbrokerId: text("iqbroker_id").notNull().unique(),
  email: text("email").notNull(),
  addedByDiscordId: text("added_by_discord_id").notNull(),
  addedAt: timestamp("added_at", { withTimezone: true }).defaultNow().notNull(),
});

export const insertApprovedAccountSchema = createInsertSchema(approvedAccountsTable).omit({
  id: true,
  addedAt: true,
});
export type InsertApprovedAccount = z.infer<typeof insertApprovedAccountSchema>;
export type ApprovedAccount = typeof approvedAccountsTable.$inferSelect;
