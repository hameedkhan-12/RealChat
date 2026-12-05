/**
 * Next.js server startup hook. Loading the validated environment here makes a
 * production deployment fail fast when WIDGET_SESSION_TOKEN_KEY (or any other
 * required secret) is missing or malformed, instead of failing on the first
 * visitor session request.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { getEnv } = await import('@/env')
    getEnv()
  }
}
