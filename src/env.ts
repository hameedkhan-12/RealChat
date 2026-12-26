import 'server-only'
import { z } from 'zod'
import { parseSessionTokenKey } from '@/lib/session'

const optional = z.string().optional()

/** Comma-separated emails, trimmed and lowercased. */
const emailList = z
  .string()
  .optional()
  .transform((v) => (v ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean))

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  NEXT_PUBLIC_APP_URL: z.string().url(),
  NEXT_PUBLIC_APP_NAME: optional,
  NEXT_PUBLIC_UPLOAD_CARE_PUBLIC_KEY: optional,
  CLERK_SECRET_KEY: z.string().min(1),
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: z.string().min(1),
  PUSHER_APP_ID: optional, PUSHER_KEY: optional, PUSHER_SECRET: optional, PUSHER_CLUSTER: optional,
  NEXT_PUBLIC_PUSHER_KEY: optional, NEXT_PUBLIC_PUSHER_CLUSTER: optional,
  UPSTASH_REDIS_REST_URL: optional, UPSTASH_REDIS_REST_TOKEN: optional,
  TURNSTILE_SECRET_KEY: optional, NEXT_PUBLIC_TURNSTILE_SITE_KEY: optional,
  SMTP_HOST: optional, SMTP_PORT: optional, SMTP_SECURE: optional,
  SMTP_USER: optional, SMTP_PASS: optional, SMTP_FROM: optional,
  CRON_SECRET: optional,
  // WhatsApp Business Platform (server-only). Enabling WhatsApp requires the
  // app secret (webhook signatures) and a verify token; per-domain access
  // tokens are stored encrypted in the database.
  WHATSAPP_APP_SECRET: optional,
  WHATSAPP_VERIFY_TOKEN: optional,
  WHATSAPP_GRAPH_VERSION: z.string().trim().regex(/^v\d+\.\d+$/).default('v25.0'),
  // `inline` processes verified webhooks in the request (no worker needed).
  // `queue` stores the event, enqueues a job and returns 200 at once; it
  // requires the worker (`npm run worker`) to be running.
  WHATSAPP_INBOUND_MODE: z.enum(['inline', 'queue']).default('inline'),
  // Embedded Signup (self-serve number onboarding). The app id is public;
  // the code exchange uses WHATSAPP_APP_SECRET, the same Meta app's secret.
  NEXT_PUBLIC_META_APP_ID: z.string().trim().regex(/^\d{5,25}$/).optional(),
  NEXT_PUBLIC_WHATSAPP_ES_CONFIG_ID: z.string().trim().regex(/^\d{5,25}$/).optional(),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
  // CRM webhooks only reach public HTTPS hosts. `true` also allows http and
  // private/loopback addresses, for local development against a test server.
  WEBHOOKS_ALLOW_PRIVATE_URLS: z.enum(['true', 'false']).default('false'),
  // Optional dedicated key for encrypted provider credentials. Falls back to a
  // key derived from WIDGET_SESSION_TOKEN_KEY.
  COMMUNICATION_SECRET_KEY: optional,
  AI_API_KEY: optional, AI_BASE_URL: optional, AI_MODEL: optional,
  // AI sales agent (Claude through Anthropic's SDK). Without a key the widget
  // keeps the knowledge-only answer above.
  ANTHROPIC_API_KEY: optional,
  AI_AGENT_MODEL: z.string().trim().min(1).default('claude-opus-5-5'),
  AI_AGENT_EFFORT: z.enum(['low', 'medium', 'high']).default('medium'),
  // Voice notes: WhatsApp audio is transcribed so the team and the agent can
  // read it. Soniox is used when its key is set, else any OpenAI-compatible
  // /audio/transcriptions endpoint. With neither, notes stay audio only.
  SONIOX_API_KEY: optional,
  SONIOX_MODEL: z.string().trim().min(1).max(32).default('stt-async-v6'),
  TRANSCRIBE_API_KEY: optional,
  TRANSCRIBE_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  TRANSCRIBE_MODEL: z.string().trim().min(1).default('gpt-4o-transcribe'),
  WIDGET_SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  // 32-byte key (base64/base64url or hex) used to encrypt the recoverable copy
  // of widget session tokens. Required in production.
  WIDGET_SESSION_TOKEN_KEY: optional,
  TRUSTED_PROXY_COUNT: z.coerce.number().int().min(0).max(5).default(1),
  RETENTION_DAYS: z.coerce.number().int().min(30).max(3650).default(365),
  SENTRY_DSN: optional,
  // Comma-separated emails of the people who run this RealChat install. They
  // see /admin, get plan upgrade requests and can change any workspace's plan.
  PLATFORM_ADMIN_EMAILS: emailList,
  // Who gets an email when the app logs an error in production (throttled).
  // Defaults to PLATFORM_ADMIN_EMAILS; set to "off" to disable.
  ALERT_EMAILS: z.string().optional(),
  // Direct (non-pooled) Postgres URL for migrations and the worker, which need
  // session features PgBouncer does not offer. Defaults to DATABASE_URL.
  DIRECT_URL: optional,
})

const PROD_REQUIRED = [
  'PUSHER_APP_ID', 'PUSHER_KEY', 'PUSHER_SECRET', 'PUSHER_CLUSTER',
  'NEXT_PUBLIC_PUSHER_KEY', 'NEXT_PUBLIC_PUSHER_CLUSTER',
  'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN',
  'TURNSTILE_SECRET_KEY', 'NEXT_PUBLIC_TURNSTILE_SITE_KEY',
  'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'CRON_SECRET',
  'WIDGET_SESSION_TOKEN_KEY',
] as const

export type Env = z.infer<typeof schema>
let cached: Env | undefined

/** Test-only: forget the validated environment so the next getEnv() re-reads
 *  process.env (vi.stubEnv changes are otherwise invisible after first use). */
export function resetEnvCacheForTests(): void {
  cached = undefined
}

export function getEnv(): Env {
  if (cached) return cached
  const parsed = schema.safeParse(process.env)
  if (!parsed.success) throw new Error('Invalid environment: ' + JSON.stringify(parsed.error.flatten().fieldErrors))
  const env = parsed.data
  // During `next build` NODE_ENV is "production" but secrets may be absent; skip the strict check there.
  const isBuild = process.env.NEXT_PHASE === 'phase-production-build'
  if (env.NODE_ENV === 'production' && !isBuild) {
    const missing = PROD_REQUIRED.filter((k) => !(env as Record<string, unknown>)[k])
    if (missing.length) throw new Error('Missing required production env vars: ' + missing.join(', '))
  }
  // Validate the encryption key shape as soon as the environment is loaded, so
  // production fails at startup/readiness instead of on the first session (and
  // never falls back to a development key in production).
  if (env.WIDGET_SESSION_TOKEN_KEY) {
    try {
      parseSessionTokenKey(env.WIDGET_SESSION_TOKEN_KEY)
    } catch (e) {
      throw new Error(
        'Invalid WIDGET_SESSION_TOKEN_KEY: ' + (e instanceof Error ? e.message : String(e)),
      )
    }
  }
  // AI provider credentials must be provided as a complete set.
  const aiVars = [env.AI_API_KEY, env.AI_BASE_URL, env.AI_MODEL]
  const aiPresent = aiVars.filter(Boolean).length
  if (aiPresent > 0 && aiPresent < 3) {
    throw new Error('AI provider configuration is partial: AI_API_KEY, AI_BASE_URL, and AI_MODEL must all be set together')
  }
  // WhatsApp webhook configuration is a pair: signature verification and the
  // callback verification token must both be present or both absent.
  const whatsappVars = [env.WHATSAPP_APP_SECRET, env.WHATSAPP_VERIFY_TOKEN]
  const whatsappPresent = whatsappVars.filter(Boolean).length
  if (whatsappPresent > 0 && whatsappPresent < 2) {
    throw new Error('WhatsApp configuration is partial: WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN must be set together')
  }
  if (env.COMMUNICATION_SECRET_KEY) {
    try {
      parseSessionTokenKey(env.COMMUNICATION_SECRET_KEY)
    } catch (e) {
      throw new Error(
        'Invalid COMMUNICATION_SECRET_KEY: ' + (e instanceof Error ? e.message : String(e)),
      )
    }
  }
  cached = env
  return env
}
