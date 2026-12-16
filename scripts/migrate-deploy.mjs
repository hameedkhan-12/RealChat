#!/usr/bin/env node
// Applies pending Prisma migrations over the direct (non-pooled) connection.
// PgBouncer's transaction mode (Neon's "-pooler" host) cannot hold the
// session advisory lock that `prisma migrate deploy` takes, so migrations use
// DIRECT_URL when it is set. Usage: npm run db:deploy
import { spawnSync } from 'node:child_process'

const url = process.env.DIRECT_URL || process.env.DATABASE_URL
if (!url) {
  console.error('Set DIRECT_URL (or DATABASE_URL) to the production database first.')
  process.exit(1)
}
if (!process.env.DIRECT_URL && /-pooler\./.test(url)) {
  console.error('DATABASE_URL is a pooled Neon URL. Set DIRECT_URL to the direct connection string (without "-pooler").')
  process.exit(1)
}
const result = spawnSync('npx', ['prisma', 'migrate', 'deploy'], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: url },
})
process.exit(result.status ?? 1)
