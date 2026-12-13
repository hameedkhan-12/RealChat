import 'server-only'
import { getEnv } from '@/env'
import { sanitizeProviderError } from '@/lib/communications'

export type GraphCredentials = { accessToken: string; graphVersion?: string }
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export class GraphError extends Error {
  constructor(
    readonly status: number,
    readonly code: number | undefined,
    message: string
  ) {
    super(message)
    this.name = 'GraphError'
  }
}

/**
 * One authenticated Graph API call. Throws GraphError with a sanitized
 * message (tokens never reach logs or the UI) on any non-2xx answer.
 */
export async function graphRequest<T>(
  credentials: GraphCredentials,
  path: string,
  options: { method?: 'GET' | 'POST' | 'DELETE'; query?: Record<string, string | undefined>; body?: unknown } = {},
  fetchImpl: FetchLike = fetch
): Promise<T> {
  const version = credentials.graphVersion || getEnv().WHATSAPP_GRAPH_VERSION
  const url = new URL(`https://graph.facebook.com/${version}/${path.replace(/^\//, '')}`)
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, value)
  }
  const response = await fetchImpl(url.toString(), {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${credentials.accessToken}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  })
  const body = (await response.json().catch(() => null)) as
    | (T & { error?: { code?: number; message?: string; error_user_msg?: string } })
    | null
  if (!response.ok || !body) {
    const error = body?.error
    throw new GraphError(
      response.status,
      error?.code,
      sanitizeProviderError(error?.error_user_msg ?? error?.message ?? `Graph API returned ${response.status}`)
    )
  }
  return body
}
