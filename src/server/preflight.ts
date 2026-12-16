import 'server-only'

export type Finding = { level: 'ok' | 'warn' | 'fail'; area: string; message: string }

type RawEnv = Record<string, string | undefined>

/**
 * Configuration mistakes that pass schema validation but break or weaken a
 * production install. Pure: reads only the given variables, never logs values.
 */
export function configFindings(env: RawEnv): Finding[] {
  const out: Finding[] = []
  const add = (level: Finding['level'], area: string, message: string) => out.push({ level, area, message })

  const appUrl = env.NEXT_PUBLIC_APP_URL ?? ''
  if (!appUrl.startsWith('https://')) add('fail', 'App URL', 'NEXT_PUBLIC_APP_URL must be the public https address, e.g. https://chat.yourcompany.com.')
  else if (/localhost|127\.0\.0\.1|vercel\.app/.test(appUrl)) add('warn', 'App URL', `${appUrl} is not a custom domain. Widget links and emails will show it.`)

  if (/^pk_test_|^sk_test_/.test(`${env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? ''}`) || /^sk_test_/.test(env.CLERK_SECRET_KEY ?? '')) {
    add('warn', 'Clerk', 'Using Clerk development keys. Create a production instance and use pk_live_/sk_live_ keys.')
  }

  const db = env.DATABASE_URL ?? ''
  if (/neon\.tech/.test(db)) {
    if (!/-pooler\./.test(db)) add('warn', 'Database', 'DATABASE_URL is the direct Neon host. Use the pooled one (host with "-pooler") for the app.')
    if (/-pooler\./.test(db) && !env.DIRECT_URL) add('warn', 'Database', 'Set DIRECT_URL to the direct Neon URL; migrations (npm run db:deploy) need it.')
  }
  if (db && !/sslmode=require|sslmode=verify/.test(db) && !/localhost|127\.0\.0\.1/.test(db)) {
    add('warn', 'Database', 'DATABASE_URL has no sslmode=require.')
  }

  if (!env.ANTHROPIC_API_KEY) add('warn', 'AI agent', 'ANTHROPIC_API_KEY is not set; the AI sales agent cannot be turned on.')
  if (!env.PLATFORM_ADMIN_EMAILS) add('warn', 'Admin', 'PLATFORM_ADMIN_EMAILS is not set; nobody can open /admin or receive plan requests and error alerts.')
  if (env.WHATSAPP_INBOUND_MODE === 'queue') add('warn', 'WhatsApp', 'WHATSAPP_INBOUND_MODE=queue needs a running worker (npm run worker). On Vercel alone, use inline.')
  if (env.CRON_SECRET && env.CRON_SECRET.length < 24) add('warn', 'Cron', 'CRON_SECRET is short; use at least 32 random characters.')
  return out
}
