import React from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatBot } from '@/hooks/chatbot/use-chatbot'

const { pusherInstances } = vi.hoisted(() => ({ pusherInstances: [] as any[] }))

vi.mock('pusher-js', () => ({
  default: class MockPusher {
    options: any
    connectionHandlers = new Map<string, Set<(...args: any[]) => void>>()
    connection = {
      bind: (event: string, handler: (...args: any[]) => void) => {
        if (!this.connectionHandlers.has(event)) this.connectionHandlers.set(event, new Set())
        this.connectionHandlers.get(event)!.add(handler)
      },
      unbind: (event: string, handler: (...args: any[]) => void) => {
        this.connectionHandlers.get(event)?.delete(handler)
      },
    }
    channels: any[] = []
    constructor(_key: string, options: any) {
      this.options = options
      pusherInstances.push(this)
    }
    subscribe(name: string) {
      const handlers = new Map<string, Set<(...args: any[]) => void>>()
      const channel = {
        name,
        bind: (event: string, handler: (...args: any[]) => void) => {
          if (!handlers.has(event)) handlers.set(event, new Set())
          handlers.get(event)!.add(handler)
        },
        unbind: vi.fn((event?: string, handler?: (...args: any[]) => void) => {
          if (event && handler) handlers.get(event)?.delete(handler)
          else handlers.clear()
        }),
        emit: (event: string, data: any) => {
          for (const handler of handlers.get(event) ?? []) handler(data)
        },
      }
      this.channels.push(channel)
      return channel
    }
    disconnect = vi.fn()
    emitConnection(event: string) {
      for (const handler of this.connectionHandlers.get(event) ?? []) handler()
    }
  },
}))

const PUBLIC_KEY = 'abcdef1234567890abcdef1234567890abcdef12'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function baseConfig(overrides: Record<string, any> = {}) {
  return {
    ok: true,
    domain: { publicKey: PUBLIC_KEY, name: 'Acme', timezone: 'UTC', defaultLocale: 'en' },
    brand: {
      name: 'Acme',
      logoUrl: null,
      primaryColor: null,
      textColor: null,
      avatarUrl: null,
      position: 'BOTTOM_RIGHT',
      welcomeMessage: null,
      consentText: null,
      privacyPolicyUrl: null,
      offlineMessage: null,
      showPoweredBy: true,
      launcherLabel: null,
    },
    features: { questionnaire: true, handoff: true, booking: true },
    turnstile: { enabled: false, siteKey: null },
    flow: { version: 1, steps: [] },
    ...overrides,
  }
}

const restoredPayload = {
  ok: true,
  chatRoomId: 'room-restored',
  consentGiven: true,
  status: 'BOT',
  currentStepKey: 'name',
  messages: [],
}

const createdPayload = { ok: true, sessionToken: 'new-token', chatRoomId: 'room-new' }

function installFetch(handlers: {
  config?: () => Response
  messages?: () => Response
  session?: () => Response
  message?: () => Response
}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/widget/config')) {
      return handlers.config ? handlers.config() : jsonResponse(baseConfig())
    }
    if (url.includes('/api/widget/messages')) {
      return handlers.messages ? handlers.messages() : jsonResponse(restoredPayload)
    }
    if (url.includes('/api/widget/session')) {
      return handlers.session ? handlers.session() : jsonResponse(createdPayload)
    }
    if (url.includes('/api/widget/message')) {
      return handlers.message ? handlers.message() : jsonResponse({ ok: true, messages: [] })
    }
    return jsonResponse({ ok: false }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function sessionCalls(fetchMock: ReturnType<typeof installFetch>): any[] {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/widget/session'))
}

function messagesCalls(fetchMock: ReturnType<typeof installFetch>): any[] {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/widget/messages'))
}

function messagePosts(fetchMock: ReturnType<typeof installFetch>): any[] {
  return fetchMock.mock.calls.filter((call: any) => {
    const [url, init] = call
    return String(url).includes('/api/widget/message') && init?.method === 'POST'
  })
}

function restoreSession() {
  window.localStorage.setItem(`realchat:${PUBLIC_KEY}:session_token`, 'stored-token')
}

function renderChat(options: Record<string, any> = {}, strict = false) {
  const wrapper = strict
    ? ({ children }: { children: React.ReactNode }) => (
        <React.StrictMode>{children}</React.StrictMode>
      )
    : undefined
  return renderHook(() => useChatBot({ publicKey: PUBLIC_KEY, ...options }), { wrapper })
}

describe('useChatBot session orchestrator', () => {
  beforeEach(() => {
    window.localStorage.clear()
    pusherInstances.length = 0
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('restores a valid session before creating a new one', async () => {
    window.localStorage.setItem(`realchat:${PUBLIC_KEY}:session_token`, 'stored-token')
    const fetchMock = installFetch({ messages: () => jsonResponse(restoredPayload) })

    const { result } = renderChat()

    await waitFor(() => expect(result.current.sessionToken).toBe('stored-token'))
    expect(result.current.chatRoomId).toBe('room-restored')
    expect(result.current.consentGiven).toBe(true)
    expect(sessionCalls(fetchMock)).toHaveLength(0)
    // Restore is read-only: no session POST and no attribution overwrite.
    expect((fetchMock.mock.calls as any[]).every(([, init]) => !init || init.method !== 'POST')).toBe(true)
  })

  it('creates exactly one session even when effects run twice', async () => {
    const fetchMock = installFetch({ messages: () => jsonResponse(restoredPayload) })

    const { result, rerender } = renderChat({}, true)
    rerender()

    await waitFor(() => expect(result.current.sessionToken).toBe('new-token'))
    expect(sessionCalls(fetchMock)).toHaveLength(1)
  })

  it('never creates a session before a Turnstile token is available', async () => {
    const fetchMock = installFetch({
      config: () => jsonResponse(baseConfig({ turnstile: { enabled: true, siteKey: 'site-key' } })),
      messages: () => jsonResponse(restoredPayload),
    })

    const { result } = renderChat()

    await waitFor(() => expect(result.current.config).toBeDefined())
    expect(sessionCalls(fetchMock)).toHaveLength(0)
    expect(result.current.sessionToken).toBeUndefined()

    act(() => result.current.onTurnstileToken('turnstile-token'))

    await waitFor(() => expect(result.current.sessionToken).toBe('new-token'))
    expect(sessionCalls(fetchMock)).toHaveLength(1)
    const body = JSON.parse((sessionCalls(fetchMock)[0] as any)[1].body)
    expect(body.turnstileToken).toBe('turnstile-token')
  })

  it('passes page URL, UTM params and locale into session creation', async () => {
    const fetchMock = installFetch({ messages: () => jsonResponse(restoredPayload) })

    const { result } = renderChat({
      pageUrl: 'https://example.com/pricing',
      utm: { utm_source: 'google', utm_campaign: 'spring' },
      locale: 'ar',
    })

    await waitFor(() => expect(result.current.sessionToken).toBe('new-token'))
    const body = JSON.parse((sessionCalls(fetchMock)[0] as any)[1].body)
    expect(body).toMatchObject({
      key: PUBLIC_KEY,
      pageUrl: 'https://example.com/pricing',
      utm: { utm_source: 'google', utm_campaign: 'spring' },
      locale: 'ar',
    })
    expect(body).not.toHaveProperty('domainId')
    expect(body).not.toHaveProperty('customerId')
  })

  it('only records consent after the server confirms it', async () => {
    let consentResponse = () => jsonResponse({ ok: false }, 500)
    const fetchMock = installFetch({
      messages: () => jsonResponse(restoredPayload),
      message: () => consentResponse(),
    })

    const { result } = renderChat()
    await waitFor(() => expect(result.current.sessionToken).toBe('new-token'))

    await act(async () => {
      await result.current.acceptConsent()
    })
    expect(result.current.consentGiven).toBe(false)
    expect(result.current.errors).toBeTruthy()

    consentResponse = () =>
      jsonResponse({ ok: true, messages: [{ id: 'm1', content: 'Next question' }] })

    await act(async () => {
      await result.current.acceptConsent()
    })
    await waitFor(() => expect(result.current.consentGiven).toBe(true))
    expect(result.current.onChats[0]?.content).toBe('Next question')
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/widget/message'))).toBe(true)
  })

  it('stores the session token under the public-key-scoped key only', async () => {
    installFetch({ messages: () => jsonResponse(restoredPayload) })

    const { result } = renderChat()
    await waitFor(() => expect(result.current.sessionToken).toBe('new-token'))

    expect(window.localStorage.getItem(`realchat:${PUBLIC_KEY}:session_token`)).toBe('new-token')
    expect(window.localStorage.getItem(`realchat:${PUBLIC_KEY}:chat_room_id`)).toBe('room-new')
    expect(window.localStorage.getItem('realchat_session_token')).toBeNull()
  })

  it('sends the visitor bearer token to Pusher auth', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUSHER_KEY', 'pusher-key')
    vi.stubEnv('NEXT_PUBLIC_PUSHER_CLUSTER', 'eu')
    installFetch({ messages: () => jsonResponse(restoredPayload) })

    const { result } = renderChat()
    await waitFor(() => expect(result.current.sessionToken).toBe('new-token'))
    await waitFor(() => expect(pusherInstances).toHaveLength(1))

    expect(pusherInstances[0].options.auth.headers).toEqual({
      Authorization: 'Bearer new-token',
    })
  })

  it('retries safely after a failed session creation', async () => {
    let attempt = 0
    const fetchMock = installFetch({
      messages: () => jsonResponse(restoredPayload),
      session: () => {
        attempt += 1
        return attempt === 1 ? jsonResponse({ ok: false }, 500) : jsonResponse(createdPayload)
      },
    })

    const { result } = renderChat()
    await waitFor(() => expect(result.current.errors).toBeTruthy())
    expect(sessionCalls(fetchMock)).toHaveLength(1)

    act(() => result.current.retrySession())
    await waitFor(() => expect(result.current.sessionToken).toBe('new-token'))
    expect(sessionCalls(fetchMock)).toHaveLength(2)

    // The idempotency key survives a failed creation so a retry can recover the
    // token from a request whose response was lost.
    const firstBody = JSON.parse((sessionCalls(fetchMock)[0] as any)[1].body)
    const retryBody = JSON.parse((sessionCalls(fetchMock)[1] as any)[1].body)
    expect(firstBody.idempotencyKey).toBeTruthy()
    expect(retryBody.idempotencyKey).toBe(firstBody.idempotencyKey)
  })

  it('discards an invalid restored session and creates a new one', async () => {
    window.localStorage.setItem(`realchat:${PUBLIC_KEY}:session_token`, 'stale-token')
    const fetchMock = installFetch({
      messages: () => jsonResponse({ ok: false, error: 'INVALID_SESSION' }, 401),
    })

    const { result } = renderChat()
    await waitFor(() => expect(result.current.sessionToken).toBe('new-token'))

    expect(sessionCalls(fetchMock)).toHaveLength(1)
    expect(window.localStorage.getItem(`realchat:${PUBLIC_KEY}:session_token`)).toBe('new-token')
  })

  it('preserves the token and allows retry on 429 during restore', async () => {
    window.localStorage.setItem(`realchat:${PUBLIC_KEY}:session_token`, 'stored-token')
    const fetchMock = installFetch({
      messages: () => jsonResponse({ ok: false, error: 'RATE_LIMITED' }, 429),
    })

    const { result } = renderChat()
    await waitFor(() => expect(result.current.errors).toBeTruthy())
    expect(result.current.sessionToken).toBeUndefined()
    expect(window.localStorage.getItem(`realchat:${PUBLIC_KEY}:session_token`)).toBe('stored-token')
    expect(sessionCalls(fetchMock)).toHaveLength(0)
  })

  it('preserves the token and allows retry on 5xx during restore', async () => {
    window.localStorage.setItem(`realchat:${PUBLIC_KEY}:session_token`, 'stored-token')
    const fetchMock = installFetch({
      messages: () => jsonResponse({ ok: false, error: 'INTERNAL' }, 500),
    })

    const { result } = renderChat()
    await waitFor(() => expect(result.current.errors).toBeTruthy())
    expect(window.localStorage.getItem(`realchat:${PUBLIC_KEY}:session_token`)).toBe('stored-token')
    expect(sessionCalls(fetchMock)).toHaveLength(0)
  })

  it('preserves the token on a network failure during restore', async () => {
    window.localStorage.setItem(`realchat:${PUBLIC_KEY}:session_token`, 'stored-token')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/widget/config')) return jsonResponse(baseConfig())
      if (url.includes('/api/widget/messages')) throw new Error('network down')
      if (url.includes('/api/widget/session')) return jsonResponse(createdPayload)
      return jsonResponse({ ok: false }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderChat()
    await waitFor(() => expect(result.current.errors).toBeTruthy())
    expect(window.localStorage.getItem(`realchat:${PUBLIC_KEY}:session_token`)).toBe('stored-token')
    expect(sessionCalls(fetchMock as any)).toHaveLength(0)
  })

  it('clears the token on 409 closed conversation during restore and creates a new one', async () => {
    window.localStorage.setItem(`realchat:${PUBLIC_KEY}:session_token`, 'stale-token')
    const fetchMock = installFetch({
      messages: () => jsonResponse({ ok: false, error: 'ROOM_CLOSED' }, 409),
    })

    const { result } = renderChat()
    await waitFor(() => expect(result.current.sessionToken).toBe('new-token'))
    expect(window.localStorage.getItem(`realchat:${PUBLIC_KEY}:session_token`)).toBe('new-token')
  })

  it('applies room.updated status and reconciles from the authoritative endpoint', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUSHER_KEY', 'pusher-key')
    vi.stubEnv('NEXT_PUBLIC_PUSHER_CLUSTER', 'eu')
    restoreSession()
    let authoritativeStatus = 'BOT'
    const fetchMock = installFetch({
      messages: () => jsonResponse({ ...restoredPayload, status: authoritativeStatus }),
    })

    const { result } = renderChat()
    await waitFor(() => expect(result.current.sessionToken).toBe('stored-token'))
    await waitFor(() => expect(pusherInstances).toHaveLength(1))

    const pusher = pusherInstances[0]
    const channel = pusher.channels[0]

    // The DB was updated before Pusher published, so the refetch sees it too.
    authoritativeStatus = 'WAITING_AGENT'
    const before = messagesCalls(fetchMock).length
    act(() => {
      channel.emit('room.updated', {
        roomId: 'room-restored',
        status: 'WAITING_AGENT',
        assignedToUserId: null,
      })
    })

    await waitFor(() => expect(result.current.status).toBe('WAITING_AGENT'))
    await waitFor(() => expect(messagesCalls(fetchMock).length).toBe(before + 1))
  })

  it('tracks realtime connection state and reconciles after reconnecting', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUSHER_KEY', 'pusher-key')
    vi.stubEnv('NEXT_PUBLIC_PUSHER_CLUSTER', 'eu')
    restoreSession()
    const fetchMock = installFetch({ messages: () => jsonResponse(restoredPayload) })

    const { result } = renderChat()
    await waitFor(() => expect(pusherInstances).toHaveLength(1))
    const pusher = pusherInstances[0]

    act(() => pusher.emitConnection('connected'))
    await waitFor(() => expect(result.current.realtimeConnected).toBe(true))

    const before = messagesCalls(fetchMock).length
    act(() => pusher.emitConnection('disconnected'))
    await waitFor(() => expect(result.current.realtimeConnected).toBe(false))

    act(() => pusher.emitConnection('connected'))
    await waitFor(() => expect(result.current.realtimeConnected).toBe(true))
    // Events missed while offline are not replayed; a reconnect refetches.
    await waitFor(() => expect(messagesCalls(fetchMock).length).toBeGreaterThan(before))
  })

  it('deduplicates a message delivered twice and appends it only once', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUSHER_KEY', 'pusher-key')
    vi.stubEnv('NEXT_PUBLIC_PUSHER_CLUSTER', 'eu')
    restoreSession()
    const messages = [{ id: 'm1', role: 'assistant', content: 'Hello from agent', createdAt: new Date().toISOString() }]
    const fetchMock = installFetch({
      messages: () => jsonResponse({ ...restoredPayload, messages }),
    })

    const { result } = renderChat()
    await waitFor(() => expect(pusherInstances).toHaveLength(1))
    const pusher = pusherInstances[0]
    const channel = pusher.channels[0]

    const before = messagesCalls(fetchMock).length
    act(() => {
      channel.emit('message.created', { roomId: 'room-restored', messageId: 'm1' })
      channel.emit('message.created', { roomId: 'room-restored', messageId: 'm1' })
    })

    await waitFor(() =>
      expect(result.current.onChats.filter((m) => m.id === 'm1')).toHaveLength(1),
    )
    await waitFor(() => expect(messagesCalls(fetchMock).length).toBe(before + 1))
  })

  it('ignores messages for a different room', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUSHER_KEY', 'pusher-key')
    vi.stubEnv('NEXT_PUBLIC_PUSHER_CLUSTER', 'eu')
    restoreSession()
    const fetchMock = installFetch({ messages: () => jsonResponse(restoredPayload) })

    const { result } = renderChat()
    await waitFor(() => expect(pusherInstances).toHaveLength(1))
    const pusher = pusherInstances[0]
    const channel = pusher.channels[0]

    const before = messagesCalls(fetchMock).length
    act(() => channel.emit('message.created', { roomId: 'other-room', messageId: 'm2' }))

    // No refetch for another room's event.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(messagesCalls(fetchMock).length).toBe(before)
    expect(result.current.status).toBe('BOT')
  })

  it('disables sending once the conversation is CLOSED', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUSHER_KEY', 'pusher-key')
    vi.stubEnv('NEXT_PUBLIC_PUSHER_CLUSTER', 'eu')
    restoreSession()
    const fetchMock = installFetch({ messages: () => jsonResponse(restoredPayload) })

    const { result } = renderChat()
    await waitFor(() => expect(pusherInstances).toHaveLength(1))
    const pusher = pusherInstances[0]
    const channel = pusher.channels[0]

    act(() => {
      channel.emit('room.updated', {
        roomId: 'room-restored',
        status: 'CLOSED',
        assignedToUserId: null,
      })
    })
    await waitFor(() => expect(result.current.status).toBe('CLOSED'))

    await act(async () => {
      await result.current.sendQuestion('hello?')
    })
    expect(messagePosts(fetchMock)).toHaveLength(0)
  })

  it('removes channel and connection handlers on unmount', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUSHER_KEY', 'pusher-key')
    vi.stubEnv('NEXT_PUBLIC_PUSHER_CLUSTER', 'eu')
    restoreSession()
    installFetch({ messages: () => jsonResponse(restoredPayload) })

    const { unmount } = renderChat()
    await waitFor(() => expect(pusherInstances).toHaveLength(1))
    const pusher = pusherInstances[0]
    const channel = pusher.channels[0]

    unmount()

    expect(channel.unbind).toHaveBeenCalled()
    expect(pusher.connectionHandlers.get('connected')?.size ?? 0).toBe(0)
    expect(pusher.disconnect).toHaveBeenCalled()
  })

  describe('start menu and out-of-hours callback', () => {
    const menuConfig = () =>
      jsonResponse(
        baseConfig({
          features: { questionnaire: true, handoff: true, booking: true, startMenu: true },
          flow: { version: 1, steps: [{ key: 'type', question: 'House or apartment?', type: 'TEXT', required: true, options: [] }] },
        })
      )
    const freshConsent = { ...restoredPayload, currentStepKey: null, flowCompleted: false }

    it('shows the menu until the visitor starts the questions', async () => {
      restoreSession()
      const fetchMock = installFetch({
        config: menuConfig,
        messages: () => jsonResponse(freshConsent),
        message: () =>
          jsonResponse({
            ok: true,
            messages: [{ id: 'p1', content: 'House or apartment?' }],
            currentStep: { key: 'type', question: 'House or apartment?', options: [] },
            flowCompleted: false,
          }),
      })
      const { result } = renderChat()
      await waitFor(() => expect(result.current.startMenuVisible).toBe(true))

      await act(async () => {
        await result.current.startFlow()
      })
      const body = JSON.parse(messagePosts(fetchMock).at(-1)[1].body)
      expect(body).toEqual({ kind: 'START_FLOW' })
      expect(result.current.currentStepKey).toBe('type')
      expect(result.current.startMenuVisible).toBe(false)
      expect(result.current.onChats.map((m) => m.content)).toEqual(['House or apartment?'])
    })

    it('hides the menu when the business turned it off', async () => {
      restoreSession()
      installFetch({ messages: () => jsonResponse(freshConsent) })
      const { result } = renderChat()
      await waitFor(() => expect(result.current.sessionToken).toBe('stored-token'))
      expect(result.current.startMenuVisible).toBe(false)
    })

    it('shows the offline message and offers a callback out of hours', async () => {
      restoreSession()
      const fetchMock = installFetch({ config: menuConfig, messages: () => jsonResponse(freshConsent) })
      const base = fetchMock.getMockImplementation() as unknown as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
      fetchMock.mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/api/widget/handoff')) {
          return jsonResponse({ ok: true, status: 'WAITING_AGENT', offline: true, offlineMessage: 'We open at 10.', hasPhone: false })
        }
        if (url.includes('/api/widget/callback')) {
          return jsonResponse({ ok: true, messages: [{ id: 'cb1', senderType: 'BOT', content: "Thanks! We'll call you back." }] })
        }
        return base(input, init)
      }) as any)
      const { result } = renderChat()
      await waitFor(() => expect(result.current.sessionToken).toBe('stored-token'))

      await act(async () => {
        await result.current.requestHandoff()
      })
      expect(result.current.onChats.some((m) => m.content === 'We open at 10.')).toBe(true)
      expect(result.current.callbackOffered).toBe(true)

      let saved = false
      await act(async () => {
        saved = await result.current.requestCallback({ phone: '+923001234567', name: 'Ayesha' })
      })
      expect(saved).toBe(true)
      expect(result.current.callbackOffered).toBe(false)
      const call = (fetchMock.mock.calls as any[]).find(([u]) => String(u).includes('/api/widget/callback'))!
      expect(JSON.parse((call[1] as RequestInit).body as string)).toEqual({ phone: '+923001234567', name: 'Ayesha' })
    })
  })

  describe('open question buttons', () => {
    const propertyOptions = ['Mixed Use', 'Residential', 'Commercial']
    const propertyState = {
      ...restoredPayload,
      currentStepKey: 'property',
      currentStepType: 'MULTI_CHOICE',
      currentStepOptions: propertyOptions,
      currentStepMessageId: 'p1',
      messages: [
        { id: 'n1', role: 'assistant', content: 'What is your name?' },
        { id: 'p1', role: 'assistant', content: 'What type of property are you looking for?' },
      ],
    }

    it('puts the buttons on the open question bubble, not the last one', async () => {
      restoreSession()
      installFetch({
        messages: () =>
          jsonResponse({
            ...propertyState,
            messages: [...propertyState.messages, { id: 'a1', role: 'assistant', content: 'Welcome back' }],
          }),
      })
      const { result } = renderChat()
      await waitFor(() => expect(result.current.onChats.find((m) => m.id === 'p1')?.options).toEqual(propertyOptions))
      expect(result.current.onChats.find((m) => m.id === 'p1')?.multiple).toBe(true)
      expect(result.current.onChats.find((m) => m.id === 'a1')?.options).toBeUndefined()
    })

    it('ignores a slow read that started before the visitor answered', async () => {
      vi.stubEnv('NEXT_PUBLIC_PUSHER_KEY', 'pusher-key')
      vi.stubEnv('NEXT_PUBLIC_PUSHER_CLUSTER', 'eu')
      restoreSession()
      let releaseSlowRead: (() => void) | null = null
      let slow = false
      installFetch({
        messages: () => {
          if (!slow) return jsonResponse(propertyState)
          // The read triggered by the realtime event answers late, with the
          // state from before the visitor's answer.
          return new Promise<Response>((resolve) => {
            releaseSlowRead = () => resolve(jsonResponse(propertyState))
          }) as unknown as Response
        },
        message: () => {
          slow = false
          return jsonResponse({
            ok: true,
            flowCompleted: false,
            currentStep: { key: 'budget', question: 'What is your budget range?', type: 'NUMBER', required: false, options: [] },
            savedAnswer: { stepKey: 'property', answer: ['Mixed Use'] },
            room: { status: 'BOT' },
            messages: [{ id: 'b1', senderType: 'BOT', kind: 'FLOW_PROMPT', content: 'What is your budget range?' }],
          })
        },
      })

      const { result } = renderChat()
      await waitFor(() => expect(result.current.onChats.find((m) => m.id === 'p1')?.options).toEqual(propertyOptions))
      await waitFor(() => expect(pusherInstances).toHaveLength(1))
      const channel = pusherInstances[0].channels[0]

      slow = true
      act(() => channel.emit('message.created', { roomId: 'room-restored', messageId: 'p1' }))
      await waitFor(() => expect(releaseSlowRead).not.toBeNull())

      await act(async () => {
        await result.current.onSelectOption(['Mixed Use'])
      })
      await waitFor(() => expect(result.current.onChats.some((m) => m.id === 'b1')).toBe(true))

      await act(async () => {
        releaseSlowRead!()
        await new Promise((r) => setTimeout(r, 20))
      })

      const budget = result.current.onChats.find((m) => m.id === 'b1')!
      expect(budget.options ?? []).toEqual([])
      expect(result.current.currentStepKey).toBe('budget')
    })

    it('sends every picked option of a "pick several" question as one answer', async () => {
      restoreSession()
      const fetchMock = installFetch({ messages: () => jsonResponse(propertyState) })
      const { result } = renderChat()
      await waitFor(() => expect(result.current.currentStepKey).toBe('property'))

      await act(async () => {
        await result.current.onSelectOption(['Mixed Use', 'Commercial'])
      })

      const body = JSON.parse((messagePosts(fetchMock)[0][1] as RequestInit).body as string)
      expect(body).toMatchObject({ kind: 'FLOW_ANSWER', stepKey: 'property', answer: ['Mixed Use', 'Commercial'] })
      expect(result.current.onChats.some((m) => m.role === 'user' && m.content === 'Mixed Use, Commercial')).toBe(true)
    })
  })
})
