import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server'
import { NextResponse } from 'next/server'
import { PUBLIC_KEY_RE } from '@/lib/public-key'
import { createRequestId, withRequestContext } from '@/lib/request-context'

const isPublicRoute = createRouteMatcher([
  '/', '/auth(.*)', '/chatbot(.*)', '/embed.js',
  '/api/widget(.*)', '/api/pusher/auth', '/api/cron(.*)', '/api/manage(.*)', '/manage(.*)',
  // Provider webhooks authenticate by signature, health checks by nothing.
  '/api/webhooks(.*)', '/api/health(.*)',
  // A buyer's payment-plan page: the unguessable link is the key.
  '/plan/(.*)', '/api/plan/(.*)',
  // A project's public page for buyers abroad (approvals, free units).
  '/p/(.*)',
])

const KEY_RE = PUBLIC_KEY_RE
const cache = new Map<string, { until: number; ancestors: string[] }>()

async function ancestorsFor(origin: string, key: string): Promise<string[]> {
  const hit = cache.get(key)
  if (hit && hit.until > Date.now()) {
    // LRU touch
    cache.delete(key)
    cache.set(key, hit)
    return hit.ancestors
  }
  try {
    const res = await fetch(`${origin}/api/widget/frame-policy?key=${encodeURIComponent(key)}`, { cache: 'no-store' })
    if (!res.ok) return []
    const data = (await res.json()) as { ancestors?: unknown }
    const ancestors = Array.isArray(data.ancestors) ? data.ancestors.filter((x): x is string => typeof x === 'string') : []
    if (cache.size > 500) cache.clear()
    cache.set(key, { until: Date.now() + 30_000, ancestors })
    return ancestors
  } catch {
    return []
  }
}

export default clerkMiddleware(async (auth, request) => {
  const requestId = createRequestId()
  return withRequestContext(requestId, async () => {
    if (!isPublicRoute(request)) await auth.protect()
    const res = NextResponse.next()
    res.headers.set('X-Request-Id', requestId)
    if (request.nextUrl.pathname === '/chatbot') {
      const key = request.nextUrl.searchParams.get('key') ?? ''
      const ancestors = KEY_RE.test(key) ? await ancestorsFor(request.nextUrl.origin, key) : []
      res.headers.set('Content-Security-Policy', `frame-ancestors 'self' ${ancestors.join(' ')}`.trim())
    }
    return res
  })
})

export const config = {
  matcher: [
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    '/(api|trpc)(.*)',
  ],
}
