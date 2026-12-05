import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const BASE_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  NEXT_PUBLIC_APP_URL: 'https://app.example.com',
  CLERK_SECRET_KEY: 'sk_test_example',
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_example',
}

const PROD_REQUIRED: Record<string, string> = {
  PUSHER_APP_ID: 'app-id',
  PUSHER_KEY: 'key',
  PUSHER_SECRET: 'secret',
  PUSHER_CLUSTER: 'eu',
  NEXT_PUBLIC_PUSHER_KEY: 'key',
  NEXT_PUBLIC_PUSHER_CLUSTER: 'eu',
  UPSTASH_REDIS_REST_URL: 'https://redis.example.com',
  UPSTASH_REDIS_REST_TOKEN: 'token',
  TURNSTILE_SECRET_KEY: 'turnstile-secret',
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'turnstile-site',
  SMTP_HOST: 'smtp.example.com',
  SMTP_USER: 'smtp-user',
  SMTP_PASS: 'smtp-pass',
  SMTP_FROM: 'noreply@example.com',
  CRON_SECRET: 'cron-secret',
  // 32 bytes, hex encoded.
  WIDGET_SESSION_TOKEN_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
}

function stub(values: Record<string, string>) {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value)
}

async function loadEnv(): Promise<typeof import('@/env')> {
  vi.resetModules()
  return import('@/env')
}

describe('production environment validation', () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    // Never inherit a build phase; getEnv skips strict checks during next build.
    delete process.env.NEXT_PHASE
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    delete process.env.NEXT_PHASE
  })

  it('fails fast in production when required secrets are missing', async () => {
    stub(BASE_ENV)
    // Explicitly blank every production-required value so the assertion is
    // independent of the developer machine's environment.
    stub(Object.fromEntries(Object.keys(PROD_REQUIRED).map((key) => [key, ''])))

    const { getEnv } = await loadEnv()
    expect(() => getEnv()).toThrow(/Missing required production env vars:/)
    expect(() => getEnv()).toThrow(/WIDGET_SESSION_TOKEN_KEY/)
  })

  it('rejects a malformed widget session token key', async () => {
    stub({ ...BASE_ENV, ...PROD_REQUIRED, WIDGET_SESSION_TOKEN_KEY: 'not-a-valid-key' })

    const { getEnv } = await loadEnv()
    expect(() => getEnv()).toThrow(/Invalid WIDGET_SESSION_TOKEN_KEY/)
  })

  it('accepts a complete production environment', async () => {
    stub({ ...BASE_ENV, ...PROD_REQUIRED })

    const { getEnv } = await loadEnv()
    expect(getEnv().NODE_ENV).toBe('production')
    expect(getEnv().WIDGET_SESSION_TTL_HOURS).toBe(24)
  })

  it('rejects partially configured AI provider credentials', async () => {
    stub({ ...BASE_ENV, ...PROD_REQUIRED, AI_API_KEY: 'key-only' })

    const { getEnv } = await loadEnv()
    expect(() => getEnv()).toThrow(/AI provider configuration is partial/)
  })
})
