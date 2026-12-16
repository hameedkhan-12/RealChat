import { beforeAll, vi } from 'vitest'

// The concurrency tests intentionally hold a row lock in one transaction while
// another request tries to acquire it. Prisma's default pool can be as small as
// one connection on serverless Postgres, which would deadlock those tests (and
// is not representative of the production pool). Give the test client a small
// but real pool.
if (process.env.DATABASE_URL && !/[?&]connection_limit=/.test(process.env.DATABASE_URL)) {
  const separator = process.env.DATABASE_URL.includes('?') ? '&' : '?'
  process.env.DATABASE_URL = `${process.env.DATABASE_URL}${separator}connection_limit=10&pool_timeout=20`
}

// Avoid real rate-limit backend and email side effects in integration tests.
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true, remaining: 9 }),
  getClientIp: () => '127.0.0.1',
}))
vi.mock('@/lib/mail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mail')>()),
  sendMail: vi.fn().mockResolvedValue(undefined),
}))

/** Required environment for getEnv() validation and real-DB integration tests. */
beforeAll(() => {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000')
  vi.stubEnv('CLERK_SECRET_KEY', 'sk_test_integration')
  vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'pk_test_integration')
  vi.stubEnv('PUSHER_SECRET', 'test-pusher-secret')
  vi.stubEnv('PUSHER_KEY', 'test-pusher-key')
  // Fixed 32-byte key (64 hex characters) for deterministic session-token
  // encryption tests.
  vi.stubEnv(
    'WIDGET_SESSION_TOKEN_KEY',
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  )

  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL must be set to run real-PG integration tests')
  }
})
