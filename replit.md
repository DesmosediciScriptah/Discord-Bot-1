# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Runs an Express API server that also hosts the IQbroker Discord verification bot.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)
- **Discord**: discord.js v14

## Discord Bot

The IQbroker Discord verification bot runs alongside the Express server.

### Commands

**User commands:**
- `/verify account_id email` — Verify IQbroker account and receive the Verified role

**Admin commands (requires Manage Server permission):**
- `/addaccount account_id email` — Add an approved IQbroker account to the list
- `/removeaccount account_id` — Remove an account from the approved list
- `/checkuser user` — Check a Discord user's verification status
- `/unverify user` — Remove verification from a Discord user

### Database Tables
- `approved_accounts` — IQbroker accounts approved by admins for verification
- `verified_users` — Discord users who have successfully verified

### Bot Token
Stored as the `DISCORD_BOT_TOKEN` secret.

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server + Discord bot locally

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.
