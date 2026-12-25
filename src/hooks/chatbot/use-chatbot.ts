'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatMessageType } from '@/schemas/conversation.schema'
import { WidgetConfigSchema } from '@/lib/validation'
import type { WidgetConfigResponse } from '@/lib/validation'
import Pusher from 'pusher-js'
import { CHANNEL, type MessageCreatedEvent, type RoomUpdatedEvent } from '@/lib/conversation-events'
import { widgetStorageKey } from '@/lib/widget-storage'
import { browserZone, localizeSlots } from '@/lib/overseas'

const REALTIME_AVAILABLE = Boolean(process.env.NEXT_PUBLIC_PUSHER_KEY && process.env.NEXT_PUBLIC_PUSHER_CLUSTER)

type Brand = WidgetConfigResponse['brand']
type WidgetConfig = WidgetConfigResponse
type ChatStatus = 'BOT' | 'WAITING_AGENT' | 'LIVE' | 'CLOSED'

type UseChatBotOptions = {
  publicKey?: string
  pageUrl?: string
  utm?: Record<string, string>
  referrer?: string
  gclid?: string
  fbclid?: string
  locale?: 'en' | 'ar'
}

export type BookingSlotView = {
  /** UTC ISO timestamp used when creating the booking. */
  start: string
  end: string
  /** Local labels in the tenant's timezone, for display only. */
  startLocal: string
  endLocal: string
  dateLocal: string
  /** The office's clock, when the slot is shown on the visitor's own. */
  officeLocal?: string
}

export type BookingConfirmedView = {
  dateLocal: string
  startLocal: string
  timezone: string
  /** A confirmation email was sent (the visitor gave an email). */
  emailed?: boolean
  officeLocal?: string
  video?: boolean
}

type UseChatBotReturn = {
  botOpened: boolean
  onOpenChatBot: () => void
  handleSendMessage: (values: { content?: string }) => void
  onSelectOption: (option: string | string[]) => void
  onBookSlot: (dateStr: string, slotTime: string) => void
  onRestartChat: (message?: string) => void
  onChats: ChatMessageType[]
  register: any
  onAiTyping: boolean
  messageWindowRef: React.RefObject<HTMLDivElement | null>
  currentBot: any
  loading: boolean
  config: WidgetConfig | undefined
  sessionToken: string | undefined
  chatRoomId: string | undefined
  consentGiven: boolean
  consentPending: boolean
  currentStepKey: string | null
  setConsentGiven: (v: boolean) => void
  requestHandoff: () => void
  /** Guided questions chosen from the start menu. */
  startFlow: () => Promise<void>
  /** The start menu is showing: consented, nothing chosen yet. */
  startMenuVisible: boolean
  /** Out-of-hours handoff: offer a callback. */
  callbackOffered: boolean
  callbackSubmitting: boolean
  requestCallback: (input: { name?: string; phone: string }) => Promise<boolean>
  status: ChatStatus
  acceptConsent: () => Promise<void>
  sendMessage: (text: string, answer?: string | null) => Promise<void>
  sendQuestion: (content: string) => Promise<void>
  errors: any
  getValues: any
  turnstileSiteKey?: string | null
  turnstileResetSignal: number
  onTurnstileToken: (token: string) => void
  onTurnstileExpired: () => void
  onTurnstileError: () => void
  retrySession: () => void
  flow: any[]
  locale: string
  realtimeConnected: boolean
  /** False when Pusher is not configured: replies then arrive by polling. */
  realtimeAvailable: boolean
  bookingOpen: boolean
  bookingLoading: boolean
  bookingError: string | null
  bookingSlots: BookingSlotView[]
  bookingSelected: BookingSlotView | null
  bookingSubmitting: boolean
  bookingConfirmed: BookingConfirmedView | null
  openBooking: () => void
  closeBooking: () => void
  selectBookingSlot: (slot: BookingSlotView | null) => void
  submitBooking: (input: BookingDetails & { video?: boolean }) => Promise<void>
  /** What the chat already knows about the visitor (from the questions), loaded with the slots. */
  bookingVisitor: BookingDetails
  /** The website offers video calls as well as site visits. */
  bookingVideoOffered: boolean
  /** The zone the slots are shown in (the visitor's when it differs from the office's). */
  bookingTimezone: string
}

export type BookingDetails = { name?: string; email?: string; phone?: string }

type SessionRestorePayload = {
  ok?: boolean
  chatRoomId?: string
  consentGiven?: boolean
  status?: ChatStatus
  currentStepKey?: string | null
  currentStepOptions?: string[]
  currentStepType?: string | null
  /** The bubble that asks the open question; its buttons go only there. */
  currentStepMessageId?: string | null
  flowCompleted?: boolean
}

type ServerMessage = {
  id: string
  role?: string
  senderType?: string
  content: string
  createdAt?: string
}

/** Merge authoritative server messages into the local list by id.
 *  - Existing server messages are updated in place (order preserved).
 *  - New server messages are appended.
 *  - An optimistic visitor bubble (no id) is dropped once the persisted copy
 *    with the same content arrives, so an event + HTTP response cannot create
 *    a duplicate. */
/**
 * Messages loaded from the server carry no buttons. Put the open question's
 * choices back on the newest bot message when it is the last thing said.
 */
type OpenQuestion = { messageId: string; options: string[]; multiple: boolean }

/** The open question from a messages payload, when it has buttons. */
function openQuestionFrom(data: SessionRestorePayload): OpenQuestion | null {
  if (!data.currentStepKey || !data.currentStepMessageId || !data.currentStepOptions?.length) return null
  return {
    messageId: data.currentStepMessageId,
    options: data.currentStepOptions,
    multiple: data.currentStepType === 'MULTI_CHOICE',
  }
}

/**
 * Put the open question's buttons back on its own bubble (after a reload the
 * stored messages carry no buttons). Matched by message id: attaching them to
 * "the last bot bubble" put an earlier question's buttons on a newer question
 * whenever a slow response arrived after the visitor had moved on.
 */
function withOpenQuestionOptions(messages: ChatMessageType[], open: OpenQuestion | null): ChatMessageType[] {
  if (!open) return messages
  const index = messages.findIndex((m) => m.id === open.messageId)
  const target = messages[index]
  if (!target || target.role !== 'assistant' || target.options?.length || target.widget) return messages
  const next = [...messages]
  next[index] = { ...target, options: open.options, multiple: open.multiple }
  return next
}

function mergeServerMessages(previous: ChatMessageType[], incoming: ServerMessage[]): ChatMessageType[] {
  const normalized = incoming
    .filter((m) => m && m.id)
    .map((m) => ({
      id: m.id,
      // `GET /api/widget/messages` returns `role`; the POST response returns
      // `senderType`. Accept both so a visitor bubble is never rendered as bot.
      role:
        m.role === 'user' || m.senderType === 'VISITOR'
          ? ('user' as const)
          : ('assistant' as const),
      content: m.content,
      createdAt: m.createdAt,
    }))

  const byId = new Map(normalized.map((m) => [m.id!, m]))
  const serverUserContents = new Set(
    normalized.filter((m) => m.role === 'user').map((m) => m.content),
  )

  const next = previous
    .filter((m) => !(m.role === 'user' && !m.id && serverUserContents.has(m.content)))
    .map((m) => (m.id && byId.has(m.id) ? { ...m, ...byId.get(m.id)! } : m))

  const existingIds = new Set(next.map((m) => m.id).filter(Boolean) as string[])
  for (const message of normalized) {
    if (!existingIds.has(message.id!)) next.push(message)
  }
  return next
}

export const useChatBot = ({
  publicKey,
  pageUrl,
  utm,
  referrer,
  gclid,
  fbclid,
  locale: requestedLocale,
}: UseChatBotOptions = {}): UseChatBotReturn => {
  const [currentBot, setCurrentBot] = useState<Brand>()
  const [config, setConfig] = useState<WidgetConfig | undefined>()
  const [sessionToken, setSessionToken] = useState<string | undefined>(undefined)
  const [chatRoomId, setChatRoomId] = useState<string | undefined>(undefined)
  const [consentGiven, setConsentGiven] = useState<boolean>(false)
  const [consentPending, setConsentPending] = useState(false)
  const messageWindowRef = useRef<HTMLDivElement | null>(null)
  const [botOpened, setBotOpened] = useState(false)
  const [loading, setLoading] = useState(Boolean(publicKey))
  const [onChats, setOnChats] = useState<ChatMessageType[]>([])
  const [onAiTyping, setOnAiTyping] = useState(false)
  const [status, setStatus] = useState<ChatStatus>('BOT')
  const [error, setError] = useState<string | null>(publicKey ? null : 'Missing widget key')
  const [currentStepKey, setCurrentStepKey] = useState<string | null>(null)
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
  const [turnstileResetSignal, setTurnstileResetSignal] = useState(0)
  const [realtimeConnected, setRealtimeConnected] = useState(false)
  const handoffRequestedRef = useRef(false)
  const [flowCompleted, setFlowCompleted] = useState(false)
  const [callbackOffered, setCallbackOffered] = useState(false)
  const [callbackSubmitting, setCallbackSubmitting] = useState(false)
  const [bookingOpen, setBookingOpen] = useState(false)
  const [bookingLoading, setBookingLoading] = useState(false)
  const [bookingError, setBookingError] = useState<string | null>(null)
  const [bookingSlots, setBookingSlots] = useState<BookingSlotView[]>([])
  const [bookingVisitor, setBookingVisitor] = useState<BookingDetails>({})
  const [bookingVideoOffered, setBookingVideoOffered] = useState(false)
  const [bookingTimezone, setBookingTimezone] = useState('')
  const [bookingSelected, setBookingSelected] = useState<BookingSlotView | null>(null)
  const [bookingSubmitting, setBookingSubmitting] = useState(false)
  const [bookingConfirmed, setBookingConfirmed] = useState<BookingConfirmedView | null>(null)

  // Guards session creation. `sessionReadyRef` is set as soon as a session is
  // restored or created so re-renders (including React StrictMode) cannot
  // start a second initialization.
  const initLockRef = useRef(false)
  const sessionReadyRef = useRef(false)
  // Only one questionnaire answer may be in flight at a time. The server is the
  // concurrency authority; this guard avoids duplicate optimistic bubbles and
  // duplicate requests from a double submit/click.
  const flowSubmittingRef = useRef(false)
  // See reconcileFromServer: orders server reads against applied answers.
  const reconcileSeqRef = useRef(0)
  const answersAppliedRef = useRef(0)

  // Stable dependency for the UTM object, which callers may recreate per render.
  const utmJson = utm && Object.keys(utm).length > 0 ? JSON.stringify(utm) : ''

  /* ----------------------------------------------------------------
   * 1. Load the shared widget configuration contract.
   * ---------------------------------------------------------------- */
  useEffect(() => {
    let cancelled = false

    if (!publicKey) return

    const loadConfig = async () => {
      try {
        const res = await fetch(`/api/widget/config?key=${encodeURIComponent(publicKey)}`)
        if (!res.ok) {
          if (!cancelled) {
            setError('Unable to load chat configuration')
            setLoading(false)
          }
          return
        }
        const data = await res.json()
        const parsed = WidgetConfigSchema.safeParse(data)
        if (!parsed.success) {
          if (!cancelled) {
            setError('Invalid chat configuration')
            setLoading(false)
          }
          return
        }
        if (cancelled) return
        setConfig(parsed.data)
        setCurrentBot(parsed.data.brand)
        setStatus('BOT')
        setError(null)
        // `loading` stays true until the session orchestrator finishes.
      } catch {
        if (!cancelled) {
          setError('Unable to load chat configuration')
          setLoading(false)
        }
      }
    }

    void loadConfig()
    return () => {
      cancelled = true
    }
  }, [publicKey])

  /* ----------------------------------------------------------------
   * 2. The single session initialization orchestrator.
   *
   * Order: restore a server-valid session -> wait for Turnstile (when
   * required) -> create exactly one session with attribution.
   * ---------------------------------------------------------------- */
  const initializeSession = useCallback(
    async (token: string | null) => {
      if (!publicKey || !config) return
      if (initLockRef.current || sessionReadyRef.current) return
      if (config.turnstile.enabled && !token) return

      initLockRef.current = true
      // Defer state writes out of the synchronous effect body; the lock above
      // already guarantees only one attempt can be in flight.
      await Promise.resolve()
      setLoading(true)
      setError(null)

      const tokenKey = widgetStorageKey(publicKey, 'session_token')
      const roomKey = widgetStorageKey(publicKey, 'chat_room_id')
      const idempotencyStorageKey = widgetStorageKey(publicKey, 'init_idempotency_key')
      let restored = false

      // Restore first: a stored token is only trusted after the server
      // validates it and returns the authoritative room state.
      const storedToken =
        typeof window !== 'undefined' ? window.localStorage.getItem(tokenKey) : null
      if (storedToken) {
        try {
          const res = await fetch('/api/widget/messages', {
            headers: { Authorization: `Bearer ${storedToken}` },
          })
          if (res.ok) {
            const data = (await res.json().catch(() => null)) as SessionRestorePayload | null
            if (data?.ok && data.chatRoomId) {
              sessionReadyRef.current = true
              restored = true
              setSessionToken(storedToken)
              setChatRoomId(data.chatRoomId)
              setConsentGiven(Boolean(data.consentGiven))
              setStatus(data.status ?? 'BOT')
              setCurrentStepKey(data.currentStepKey ?? null)
              setFlowCompleted(Boolean(data.flowCompleted))
              if (typeof window !== 'undefined') {
                window.localStorage.setItem(roomKey, data.chatRoomId)
                window.localStorage.removeItem(idempotencyStorageKey)
              }

              // Record this visit as a possible last touch. A direct revisit with
              // no acquisition data is ignored server-side, so a known campaign
              // is never erased.
              const touchBody: Record<string, unknown> = {}
              if (pageUrl) touchBody.pageUrl = pageUrl
              if (utmJson) touchBody.utm = JSON.parse(utmJson)
              if (referrer) touchBody.referrer = referrer
              if (gclid) touchBody.gclid = gclid
              if (fbclid) touchBody.fbclid = fbclid
              if (Object.keys(touchBody).length > 0) {
                void fetch('/api/widget/touch', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${storedToken}`,
                  },
                  body: JSON.stringify(touchBody),
                }).catch(() => undefined)
              }
            } else {
              // Malformed restore payload: clear and create a new session.
              if (typeof window !== 'undefined') {
                window.localStorage.removeItem(tokenKey)
                window.localStorage.removeItem(roomKey)
              }
            }
          } else if (res.status === 429 || res.status >= 500) {
            // Temporary failure: preserve the token and allow retry without
            // creating a new session.
            setError(
              res.status === 429
                ? 'Too many requests. Please retry.'
                : 'Unable to restore session. Please retry.'
            )
            setLoading(false)
            initLockRef.current = false
            return
          } else {
            // 401 invalid/expired, 409 closed conversation, or other 4xx:
            // clear the stale token and follow the new-session path.
            if (typeof window !== 'undefined') {
              window.localStorage.removeItem(tokenKey)
              window.localStorage.removeItem(roomKey)
            }
          }
        } catch {
          // Network failure: preserve the token and allow retry.
          setError('Network error. Please retry.')
          setLoading(false)
          initLockRef.current = false
          return
        }
      }

      if (restored) {
        setLoading(false)
        initLockRef.current = false
        return
      }

      // Never create a session without a token when Turnstile is required.
      if (config.turnstile.enabled && !token) {
        setLoading(false)
        initLockRef.current = false
        return
      }

      let idempotencyKey: string | undefined
      if (typeof window !== 'undefined') {
        const stored = window.localStorage.getItem(idempotencyStorageKey)
        if (stored) idempotencyKey = stored
        else {
          idempotencyKey = crypto.randomUUID()
          window.localStorage.setItem(idempotencyStorageKey, idempotencyKey)
        }
      }

      try {
        const body: Record<string, unknown> = { key: publicKey }
        if (token) body.turnstileToken = token
        if (pageUrl) body.pageUrl = pageUrl
        if (utmJson) body.utm = JSON.parse(utmJson)
        if (referrer) body.referrer = referrer
        if (gclid) body.gclid = gclid
        if (fbclid) body.fbclid = fbclid
        if (requestedLocale) body.locale = requestedLocale
        if (idempotencyKey) body.idempotencyKey = idempotencyKey

        const res = await fetch('/api/widget/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        const data = await res.json().catch(() => null)

        if (!res.ok || !data?.ok || !data.sessionToken || !data.chatRoomId) {
          if (res.status === 403) {
            // The Turnstile token was rejected or expired. Ask the component
            // to reset the widget so a fresh token can be issued.
            setTurnstileToken(null)
            setTurnstileResetSignal((n) => n + 1)
            setError('Verification failed. Please try again.')
          } else {
            setError('Unable to start session')
          }
          return
        }

        sessionReadyRef.current = true
        setSessionToken(data.sessionToken)
        setChatRoomId(data.chatRoomId)
        setConsentGiven(false)
        setCurrentStepKey(null)
        setError(null)
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(tokenKey, data.sessionToken)
          window.localStorage.setItem(roomKey, data.chatRoomId)
          window.localStorage.removeItem(idempotencyStorageKey)
        }
      } catch {
        setError('Unable to start session')
      } finally {
        setLoading(false)
        initLockRef.current = false
      }
    },
    [publicKey, config, pageUrl, utmJson, referrer, gclid, fbclid, requestedLocale]
  )

  // The only automatic entry point into the orchestrator. Deferring the call
  // keeps the effect free of synchronous state updates (the lock still makes
  // the attempt idempotent).
  useEffect(() => {
    if (!publicKey || !config) return
    if (sessionReadyRef.current) return
    if (config.turnstile.enabled && !turnstileToken) return
    const timer = setTimeout(() => {
      void initializeSession(turnstileToken)
    }, 0)
    return () => clearTimeout(timer)
  }, [publicKey, config, turnstileToken, initializeSession])

  const onTurnstileToken = useCallback((token: string) => {
    setTurnstileToken(token)
    setError(null)
  }, [])

  const onTurnstileExpired = useCallback(() => {
    setTurnstileToken(null)
  }, [])

  const onTurnstileError = useCallback(() => {
    setError('Verification could not be completed. Please refresh the page.')
    setLoading(false)
  }, [])

  const retrySession = useCallback(() => {
    setError(null)
    void initializeSession(turnstileToken)
  }, [initializeSession, turnstileToken])

  /* ----------------------------------------------------------------
   * 3. Load persisted messages once a session exists.
   * ---------------------------------------------------------------- */
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      if (!chatRoomId || !sessionToken) return
      try {
        const res = await fetch('/api/widget/messages', {
          headers: { Authorization: `Bearer ${sessionToken}` },
        })
        if (res.status === 409 && !cancelled) {
          setStatus('CLOSED')
          return
        }
        if (res.ok) {
          const data = await res.json()
          if (data.ok && data.messages && !cancelled) {
            if (data.status) setStatus(data.status)
            if ('currentStepKey' in data) setCurrentStepKey(data.currentStepKey ?? null)
            setOnChats((prev) => withOpenQuestionOptions(mergeServerMessages(prev, data.messages), openQuestionFrom(data)))
          }
        }
      } catch {
        // messages load failure is non-fatal
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [chatRoomId, sessionToken])

  /* ----------------------------------------------------------------
   * 4. Reconcile local state from PostgreSQL. Pusher events are only
   * notifications; the persisted messages/status are authoritative.
   * ---------------------------------------------------------------- */
  const reconcileFromServer = useCallback(async () => {
    if (!sessionToken) return
    // Responses can come back out of order on a slow connection. Only the
    // newest read may change state, and never one that started before an
    // answer was applied: that answer's response is newer than this read.
    const seq = ++reconcileSeqRef.current
    const answersAtStart = answersAppliedRef.current
    const isStale = () => seq !== reconcileSeqRef.current || answersAtStart !== answersAppliedRef.current
    try {
      const res = await fetch('/api/widget/messages', {
        headers: { Authorization: `Bearer ${sessionToken}` },
      })
      if (isStale()) return
      if (!res.ok) {
        // A closed conversation cannot be read through this endpoint, but the
        // visitor still needs to see the terminal state.
        if (res.status === 409) setStatus('CLOSED')
        return
      }
      const data = (await res.json().catch(() => null)) as
        | (SessionRestorePayload & { messages?: ServerMessage[] })
        | null
      if (!data?.ok || isStale()) return
      if (data.status) setStatus(data.status)
      if ('currentStepKey' in data) setCurrentStepKey(data.currentStepKey ?? null)
      if (Array.isArray(data.messages)) {
        setOnChats((prev) => withOpenQuestionOptions(mergeServerMessages(prev, data.messages!), openQuestionFrom(data)))
      }
    } catch {
      // Non-fatal; the message is persisted in the DB and will appear on the
      // next successful reconcile/reconnect.
    }
  }, [sessionToken])

  /* ----------------------------------------------------------------
   * 5. Subscribe to the room channel. Pusher auth must receive the
   * visitor's bearer token or the server rejects the subscription.
   * The token is sent in the Authorization header, never a query param.
   * ---------------------------------------------------------------- */
  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_PUSHER_KEY
    const cluster = process.env.NEXT_PUBLIC_PUSHER_CLUSTER

    if (!key || !cluster || !chatRoomId || !sessionToken) {
      return
    }

    const pusher = new Pusher(key, {
      cluster,
      authEndpoint: '/api/pusher/auth',
      auth: { headers: { Authorization: `Bearer ${sessionToken}` } },
      disableStats: true,
      enabledTransports: ['ws', 'wss'],
    })

    const roomCh = CHANNEL.room(chatRoomId)
    const channel = pusher.subscribe(roomCh)

    const seenMessageIds = new Set<string>()

    const onMessageCreated = (data: MessageCreatedEvent) => {
      if (data.roomId !== chatRoomId) return
      // The same message can arrive on both the room and domain channel; only
      // reconcile once per id.
      if (seenMessageIds.has(data.messageId)) return
      seenMessageIds.add(data.messageId)
      void reconcileFromServer()
    }

    const onRoomUpdated = (data: RoomUpdatedEvent) => {
      if (data.roomId !== chatRoomId) return
      if (data.status) {
        setStatus(data.status)
        if (data.status === 'BOT') handoffRequestedRef.current = false
      }
      // Closed rooms cannot be read through the messages endpoint; the event
      // status is enough to disable the composer. For all other transitions
      // refetch the authoritative state.
      if (data.status !== 'CLOSED') void reconcileFromServer()
    }

    const onConnected = () => {
      setRealtimeConnected(true)
      // Events missed while disconnected are not replayed; reconcile instead.
      void reconcileFromServer()
    }
    const onDisconnected = () => setRealtimeConnected(false)

    channel.bind('message.created', onMessageCreated)
    channel.bind('room.updated', onRoomUpdated)
    pusher.connection.bind('connected', onConnected)
    pusher.connection.bind('disconnected', onDisconnected)
    pusher.connection.bind('unavailable', onDisconnected)

    return () => {
      channel.unbind('message.created', onMessageCreated)
      channel.unbind('room.updated', onRoomUpdated)
      pusher.connection.unbind('connected', onConnected)
      pusher.connection.unbind('disconnected', onDisconnected)
      pusher.connection.unbind('unavailable', onDisconnected)
      pusher.disconnect()
    }
  }, [chatRoomId, sessionToken, reconcileFromServer])

  /*
   * Without a live connection (Pusher not configured, or down), poll while a
   * person may be replying so agent messages still reach the visitor.
   */
  useEffect(() => {
    if (realtimeConnected || !chatRoomId || !sessionToken || !botOpened) return
    if (status !== 'WAITING_AGENT' && status !== 'LIVE') return
    const timer = window.setInterval(() => void reconcileFromServer(), 5000)
    return () => window.clearInterval(timer)
  }, [realtimeConnected, chatRoomId, sessionToken, botOpened, status, reconcileFromServer])

  const notifyResize = useCallback(() => {
    if (typeof window === 'undefined' || !window.parent || window.parent === window) return
    const position =
      (config?.brand.position ?? 'BOTTOM_RIGHT') === 'BOTTOM_LEFT' ? 'BOTTOM_LEFT' : 'BOTTOM_RIGHT'
    window.parent.postMessage({ type: 'widget:state', open: botOpened, position, hasLabel: true }, '*')
  }, [botOpened, config])

  useEffect(() => {
    notifyResize()
  }, [notifyResize])

  const sendMessage = useCallback(
    async (text: string, answer?: string | string[] | null) => {
      if (!sessionToken || status === 'CLOSED') return
      // The server serializes and deduplicates answers. This ref only prevents
      // the same tab from firing two requests for one click/submit.
      if (flowSubmittingRef.current) return

      const stepKey = currentStepKey ?? ''
      if (!stepKey) {
        setError('Questionnaire state is out of date. Please refresh the page.')
        return
      }

      flowSubmittingRef.current = true
      const answerValue = answer ?? text
      const idempotencyKey = crypto.randomUUID()

      const userMsg: ChatMessageType = { role: 'user', content: text }
      setOnChats((prev) => [...prev, userMsg])
      setOnAiTyping(true)
      setError(null)
      try {
        const res = await fetch('/api/widget/message', {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'FLOW_ANSWER',
            stepKey,
            answer: answerValue,
            idempotencyKey,
          }),
        })
        setOnAiTyping(false)
        const data = await res.json().catch(() => null)
        // Any read that started before this response is now out of date.
        answersAppliedRef.current++
        if (!res.ok || !data?.ok) {
          setOnChats((prev) => prev.filter((m) => m !== userMsg))
          const code = data?.error
          if (code === 'STALE_SUBMISSION') {
            setError('This question has already been answered. Updating…')
            void reconcileFromServer()
          } else if (code === 'FLOW_CONFIGURATION_CHANGED') {
            setError('This questionnaire was updated. Please refresh the page.')
            void reconcileFromServer()
          } else if (code === 'NOT_IN_BOT_MODE') {
            setError('A person is handling this conversation.')
            void reconcileFromServer()
          } else if (code === 'NO_ACTIVE_STEP') {
            setError('This questionnaire has ended.')
            void reconcileFromServer()
          } else if (code === 'RATE_LIMITED') {
            setError('Too many messages. Please wait a moment and try again.')
          } else {
            setError(res.status >= 500 ? 'Something went wrong on our side. Please send that again.' : 'Failed to send message')
            // The answer may have been saved before the error; pick up the real state.
            void reconcileFromServer()
          }
          return
        }

        // Not accepted (a typed answer that matches no option, a bad phone
        // number): keep what they typed and ask again with a short hint.
        if (data.invalid) {
          const now = new Date().toISOString()
          setOnChats((prev) => [
            ...prev,
            {
              role: 'assistant',
              content: data.hint || 'Please choose one of the options.',
              createdAt: now,
              options: Array.isArray(data.currentStep?.options) ? data.currentStep.options : [],
              multiple: data.currentStep?.type === 'MULTI_CHOICE',
            },
          ])
          return
        }

        // The server response is authoritative for the next step.
        if (data.currentStep) {
          setCurrentStepKey(data.currentStep.key)
          // Only append a prompt that the server actually persisted. Duplicate
          // replays and invalid answers return the current step without a new
          // message, so appending here would create a duplicate bubble.
          const serverBotId = Array.isArray(data.messages) ? data.messages[0]?.id : undefined
          if (serverBotId) {
            const botMsg: ChatMessageType = {
              id: serverBotId,
              role: 'assistant',
              content: data.currentStep.question,
              createdAt: new Date().toISOString(),
              options: Array.isArray(data.currentStep.options) ? data.currentStep.options : [],
              multiple: data.currentStep.type === 'MULTI_CHOICE',
            }
            setOnChats((prev) => {
              const index = prev.findIndex((m) => m.id === serverBotId)
              if (index >= 0) {
                const next = [...prev]
                next[index] = { ...next[index], ...botMsg }
                return next
              }
              return [...prev, botMsg]
            })
          }
        } else if (data.flowCompleted) {
          setCurrentStepKey(null)
        }

        if (data.flowCompleted) {
          setStatus('BOT')
          setFlowCompleted(true)
          const actionsMsg: ChatMessageType = {
            role: 'assistant',
            content: 'Thank you! How would you like to proceed?',
            createdAt: new Date().toISOString(),
            widget: 'chat-ended',
            widgetData: { actions: data.actions ?? [] },
          }
          // A retry of the final answer must not append a second actions bubble.
          setOnChats((prev) =>
            prev[prev.length - 1]?.widget === 'chat-ended' ? prev : [...prev, actionsMsg],
          )
        }
      } catch {
        setOnChats((prev) => prev.filter((m) => m !== userMsg))
        setOnAiTyping(false)
        setError('Failed to send message')
        // The request may have committed even if the response was lost. Pull
        // the persisted messages/step so a retry does not duplicate a prompt.
        void reconcileFromServer()
      } finally {
        flowSubmittingRef.current = false
      }
    },
    [sessionToken, currentStepKey, status, reconcileFromServer]
  )

  const handleSendMessage = async (values: { content?: string }) => {
    if (values.content) await sendMessage(values.content)
  }

  const onSelectOption = async (option: string | string[]) => {
    if (Array.isArray(option)) {
      if (option.length) await sendMessage(option.join(', '), option)
      return
    }
    await sendMessage(option)
  }
  const openBooking = async () => {
    setBookingOpen(true)
    setBookingError(null)
    setBookingConfirmed(null)
    setBookingSelected(null)
    setBookingSlots([])
    if (!sessionToken) {
      setBookingError('The chat session is still starting. Please try again in a moment.')
      return
    }
    setBookingLoading(true)
    try {
      const from = new Date().toISOString()
      const to = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString()
      const res = await fetch(
        `/api/widget/availability?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        { headers: { Authorization: `Bearer ${sessionToken}` } },
      )
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) {
        setBookingError(
          data?.error === 'RATE_LIMITED'
            ? 'Too many requests. Please try again in a minute.'
            : 'Could not load available times.',
        )
        return
      }
      const officeZone = typeof data.timezone === 'string' ? data.timezone : config?.domain.timezone ?? ''
      const visitorZone = browserZone()
      const slots: BookingSlotView[] = Array.isArray(data.slots) ? data.slots : []
      const shown = localizeSlots(slots, officeZone, visitorZone)
      setBookingSlots(shown)
      setBookingTimezone(shown.some((s) => s.officeLocal) && visitorZone ? visitorZone : officeZone)
      setBookingVideoOffered(data.videoVisits === true)
      const v = data.visitor ?? {}
      setBookingVisitor({ name: v.name || undefined, email: v.email || undefined, phone: v.phone || undefined })
    } catch {
      setBookingError('Could not load available times.')
    } finally {
      setBookingLoading(false)
    }
  }

  const closeBooking = () => {
    setBookingOpen(false)
    setBookingError(null)
    setBookingSelected(null)
    setBookingConfirmed(null)
    setBookingSubmitting(false)
  }

  const selectBookingSlot = (slot: BookingSlotView | null) => {
    setBookingError(null)
    setBookingSelected(slot)
  }

  const submitBooking = async (input: BookingDetails & { video?: boolean }) => {
    if (!sessionToken || !bookingSelected || bookingSubmitting) return
    const slot = bookingSelected
    setBookingSubmitting(true)
    setBookingError(null)
    let visitorTimezone: string | undefined
    try {
      visitorTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
    } catch {
      // timezone is optional; the server falls back to the tenant/server timezone
    }
    try {
      const res = await fetch('/api/widget/booking', {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startsAt: slot.start,
          // Left out: the server uses what the chat already collected.
          name: input.name || undefined,
          email: input.email || undefined,
          phone: input.phone || undefined,
          visitorTimezone,
          mode: input.video && bookingVideoOffered ? 'VIDEO' : undefined,
        }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) {
        const code = data?.error
        setBookingError(
          code === 'SLOT_UNAVAILABLE' || code === 'INVALID_DURATION'
            ? 'That time is no longer available. Please pick another slot.'
            : code === 'RATE_LIMITED'
              ? 'Too many booking attempts. Please wait a moment.'
              : code === 'MIN_NOTICE_REQUIRED'
                ? 'That slot is too soon. Please pick a later time.'
                : code === 'NAME_REQUIRED'
                  ? 'Please enter your name.'
                  : code === 'CONTACT_REQUIRED'
                    ? 'Please enter a phone number or email so we can reach you.'
                    : code === 'VIDEO_VISITS_OFF'
                      ? 'Video calls are not available right now. Please book a visit instead.'
                    : res.status === 400
                      ? 'Please check your details.'
                      : 'Could not confirm the booking. Please try again.',
        )
        return
      }
      const emailed = Boolean(data.emailed)
      setBookingConfirmed({
        emailed,
        dateLocal: slot.dateLocal,
        startLocal: slot.startLocal,
        officeLocal: slot.officeLocal,
        timezone: bookingTimezone || config?.domain.timezone || '',
        video: Boolean(input.video && bookingVideoOffered),
      })
      setBookingSelected(null)
      setOnChats((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `${input.video && bookingVideoOffered ? 'Video call booked' : 'Booked'} for ${slot.dateLocal} at ${slot.startLocal}${slot.officeLocal ? ` your time (${slot.officeLocal})` : ''}. ${emailed ? 'A confirmation email is on its way.' : 'Our team will confirm with you.'}`,
        },
      ])
    } catch {
      setBookingError('Could not confirm the booking. Please try again.')
    } finally {
      setBookingSubmitting(false)
    }
  }

  const onBookSlot = () => {
    void openBooking()
  }
  /** "No thanks" on the next-step buttons: hide them and invite a question. Keeps the conversation. */
  const onRestartChat = (message = 'No problem! Ask me anything about our projects.') => {
    setOnChats((prev) => [
      ...prev.map((m) => (m.widget === 'chat-ended' ? { ...m, widget: undefined } : m)),
      { role: 'assistant', content: message, createdAt: new Date().toISOString() },
    ])
  }

  const sendQuestion = useCallback(
    async (content: string) => {
      if (!sessionToken || status === 'CLOSED') return
      const userMsg: ChatMessageType = { role: 'user', content }
      setOnChats((prev) => [...prev, userMsg])
      setOnAiTyping(true)
      setError(null)
      try {
        const res = await fetch('/api/widget/message', {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: 'QUESTION', content }),
        })
        setOnAiTyping(false)
        if (!res.ok) {
          setOnChats((prev) => prev.filter((m) => m !== userMsg))
          setError('Failed to send question')
          return
        }
        const data = await res.json()
        if (!data.ok) {
          setOnChats((prev) => prev.filter((m) => m !== userMsg))
          setError('Failed to send question')
          return
        }
        // Remove the optimistic bubble and merge the authoritative messages
        // (visitor + bot) by id. A Pusher event that arrived first is updated,
        // not duplicated.
        const incoming = Array.isArray(data.messages) ? data.messages : []
        setOnChats((prev) =>
          mergeServerMessages(
            prev.filter((m) => m !== userMsg),
            incoming,
          ),
        )
        if (data.flowCompleted) {
          setStatus('CLOSED')
        } else if (data.room?.status === 'WAITING_AGENT') {
          // The AI agent handed the chat to the sales team.
          setStatus('WAITING_AGENT')
        }
      } catch {
        setOnChats((prev) => prev.filter((m) => m !== userMsg))
        setOnAiTyping(false)
        setError('Failed to send question')
      }
    },
    [sessionToken, status]
  )

  const acceptConsent = useCallback(async () => {
    if (!sessionToken || consentPending) return
    setConsentPending(true)
    setError(null)
    try {
      const res = await fetch('/api/widget/message', {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'CONSENT', accepted: true }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) {
        // Consent is only ever recorded after the server confirms it.
        setError('Failed to accept consent')
        return
      }
      setConsentGiven(true)
      setStatus('BOT')
      if (data.currentStep?.key) setCurrentStepKey(data.currentStep.key)
      const messages = Array.isArray(data.messages)
        ? data.messages.map((m: any) => ({
            id: m.id,
            role: 'assistant' as const,
            content: m.content,
            createdAt: m.createdAt,
            options: Array.isArray(data.currentStep?.options) ? data.currentStep.options : undefined,
            multiple: data.currentStep?.type === 'MULTI_CHOICE',
          }))
        : []
      setOnChats(messages)
    } catch {
      setError('Failed to accept consent')
    } finally {
      setConsentPending(false)
    }
  }, [sessionToken, consentPending])

  const startFlow = useCallback(async () => {
    if (!sessionToken || flowSubmittingRef.current) return
    flowSubmittingRef.current = true
    setError(null)
    setOnAiTyping(true)
    try {
      const res = await fetch('/api/widget/message', {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'START_FLOW' }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) {
        setError('Could not start. Please try again.')
        return
      }
      if (data.flowCompleted) {
        // No questions configured: go straight to the next-step choices.
        setFlowCompleted(true)
        setOnChats((prev) => [
          ...prev,
          { role: 'assistant', content: 'How would you like to proceed?', widget: 'chat-ended' },
        ])
      }
      if (data.currentStep?.key) setCurrentStepKey(data.currentStep.key)
      const options = Array.isArray(data.currentStep?.options) ? data.currentStep.options : undefined
      const incoming: ChatMessageType[] = Array.isArray(data.messages)
        ? data.messages.map((m: any) => ({
            id: m.id,
            role: 'assistant' as const,
            content: m.content,
            createdAt: m.createdAt,
            options,
            multiple: data.currentStep?.type === 'MULTI_CHOICE',
          }))
        : []
      setOnChats((prev) => {
        const ids = new Set(prev.map((m) => m.id).filter(Boolean))
        return [...prev, ...incoming.filter((m) => !ids.has(m.id))]
      })
    } catch {
      setError('Could not start. Please try again.')
    } finally {
      flowSubmittingRef.current = false
      setOnAiTyping(false)
    }
  }, [sessionToken])

  const requestCallback = useCallback(
    async (input: { name?: string; phone: string }) => {
      if (!sessionToken || callbackSubmitting) return false
      setCallbackSubmitting(true)
      setError(null)
      try {
        const res = await fetch('/api/widget/callback', {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok || !data?.ok) {
          setError(res.status === 400 ? 'Please enter a valid phone number.' : 'Could not save your number.')
          return false
        }
        setCallbackOffered(false)
        if (Array.isArray(data.messages)) setOnChats((prev) => mergeServerMessages(prev, data.messages))
        return true
      } catch {
        setError('Could not save your number.')
        return false
      } finally {
        setCallbackSubmitting(false)
      }
    },
    [sessionToken, callbackSubmitting]
  )

  const requestHandoff = async () => {
    if (!sessionToken) return
    if (status === 'CLOSED') return
    try {
      const res = await fetch('/api/widget/handoff', {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'visitor requested' }),
      })
      if (!res.ok) return
      const data = await res.json()
      if (data.ok) {
        setStatus(data.status ?? 'WAITING_AGENT')
        // Repeated requests must not stack duplicate confirmations.
        if (!handoffRequestedRef.current) {
          handoffRequestedRef.current = true
          const content = data.offline
            ? data.offlineMessage ||
              "Our team is away right now. Leave your number and we'll call you back, or book a visit."
            : 'A person will be with you shortly.'
          setOnChats((prev) => [...prev, { role: 'assistant', content }])
          if (data.offline && !data.hasPhone) setCallbackOffered(true)
        }
        // Reconcile the authoritative status/messages after the transition.
        void reconcileFromServer()
      }
    } catch {
      // handoff failure is non-fatal
    }
  }

  const startMenuVisible =
    Boolean(config?.features.startMenu) &&
    consentGiven &&
    status === 'BOT' &&
    !currentStepKey &&
    !flowCompleted &&
    !onChats.some((m) => m.role === 'user')

  const turnstileSiteKey = config?.turnstile.siteKey ?? undefined
  const flow = config?.flow.steps ?? []
  const locale = config?.domain.defaultLocale ?? 'en'

  return {
    botOpened,
    onOpenChatBot: () => setBotOpened((p) => !p),
    handleSendMessage,
    onSelectOption,
    onBookSlot,
    onRestartChat,
    onChats,
    register: null as any,
    onAiTyping,
    messageWindowRef,
    currentBot,
    loading,
    config,
    sessionToken,
    chatRoomId,
    consentGiven,
    consentPending,
    currentStepKey,
    setConsentGiven,
    requestHandoff,
    status,
    acceptConsent,
    startFlow,
    startMenuVisible,
    callbackOffered,
    callbackSubmitting,
    requestCallback,
    sendMessage,
    sendQuestion,
    getValues: null as any,
    errors: error,
    turnstileSiteKey,
    turnstileResetSignal,
    onTurnstileToken,
    onTurnstileExpired,
    onTurnstileError,
    retrySession,
    flow,
    locale,
    realtimeConnected,
    realtimeAvailable: REALTIME_AVAILABLE,
    bookingOpen,
    bookingLoading,
    bookingError,
    bookingSlots,
    bookingSelected,
    bookingSubmitting,
    bookingConfirmed,
    openBooking: () => {
      void openBooking()
    },
    closeBooking,
    selectBookingSlot,
    submitBooking,
    bookingVisitor,
    bookingVideoOffered,
    bookingTimezone,
  }
}

export const useRealTime = (
  _chatRoom: string,
  _setChats: React.Dispatch<React.SetStateAction<any[]>>
) => {
  // no-op stub for backward compatibility with dead real-time.tsx
}
