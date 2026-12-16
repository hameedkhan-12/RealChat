/**
 * Go-live preflight: `npm run preflight` with the production environment
 * loaded (e.g. `vercel env pull .env.production.local` then
 * `set -a; . ./.env.production.local; set +a; npm run preflight`).
 * Checks configuration, the database and migrations, SMTP and Redis, and the
 * AI key, without sending anything. Exits 1 when something must be fixed.
 */
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { configFindings, type Finding } from '@/server/preflight'

;(process.env as Record<string, string>).NODE_ENV = 'production'

const findings: Finding[] = []
const add = (level: Finding['level'], area: string, message: string) => findings.push({ level, area, message })

async function check(area: string, run: () => Promise<string>) {
  try {
    add('ok', area, await run())
  } catch (error) {
    add('fail', area, error instanceof Error ? error.message.split('\n').filter(Boolean).pop()!.slice(0, 300) : String(error))
  }
}

async function main() {
  const { getEnv } = await import('@/env')
  let envOk = true
  try {
    getEnv()
    add('ok', 'Environment', 'All required variables are set and valid.')
  } catch (error) {
    envOk = false
    add('fail', 'Environment', error instanceof Error ? error.message : String(error))
  }
  findings.push(...configFindings(process.env))

  if (process.env.DATABASE_URL) {
    const { client } = await import('@/lib/prisma')
    await check('Database', async () => {
      const start = Date.now()
      await client.$queryRaw`SELECT 1`
      return `Connected in ${Date.now() - start} ms.`
    })
    await check('Migrations', async () => {
      const dir = path.join(process.cwd(), 'prisma', 'migrations')
      const expected = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
      const rows = await client.$queryRaw<{ migration_name: string }[]>`
        SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`
      const applied = new Set(rows.map((r) => r.migration_name))
      const pending = expected.filter((m) => !applied.has(m))
      if (pending.length) throw new Error(`${pending.length} pending (${pending.slice(-3).join(', ')}). Run npm run db:deploy.`)
      return `All ${expected.length} applied.`
    })
    await client.$disconnect()
  }

  if (envOk && process.env.SMTP_HOST) {
    const { verifyMailTransport } = await import('@/lib/mail')
    await check('Email (SMTP)', async () => {
      await verifyMailTransport()
      return `Signed in to ${process.env.SMTP_HOST}.`
    })
  }

  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    const { getRedis } = await import('@/lib/rate-limit')
    await check('Redis (Upstash)', async () => {
      const pong = await getRedis()!.ping()
      return `Replied ${pong}.`
    })
  }

  if (process.env.ANTHROPIC_API_KEY) {
    await check('AI provider', async () => {
      const { default: Anthropic } = await import('@anthropic-ai/sdk')
      const model = process.env.AI_AGENT_MODEL || 'claude-opus-5-5'
      // Free call: confirms the key works and the model exists, uses no tokens.
      await new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }).models.retrieve(model)
      return `Key works; ${model} is available.`
    })
  }

  const mark = { ok: '✓', warn: '!', fail: '✗' } as const
  for (const f of findings) console.log(`${mark[f.level]} ${f.area.padEnd(16)} ${f.message}`)
  const failed = findings.filter((f) => f.level === 'fail').length
  const warned = findings.filter((f) => f.level === 'warn').length
  console.log(`\n${failed} to fix, ${warned} to review.`)
  process.exit(failed ? 1 : 0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
