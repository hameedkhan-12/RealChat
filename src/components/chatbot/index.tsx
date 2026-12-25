'use client'

import { useEffect, useRef, useState } from 'react'
import { useChatBot } from '@/hooks/chatbot/use-chatbot'
import { getStrings } from '@/lib/i18n'
import type { Lang } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { X, Send, Maximize2, User } from 'lucide-react'
import { SlotPickerDrawer } from './slot-picker-drawer'

type Props = {
  publicKey?: string
  pageUrl?: string
  utm?: Record<string, string>
  referrer?: string
  gclid?: string
  fbclid?: string
  lang?: 'en' | 'ar'
}

type ChatMessageType = {
  id: string
  role: string
  content: string
  createdAt?: string
  options?: string[]
  multiple?: boolean
  widget?: string
  widgetData?: any
}

type ChatOption = { label: string; value: string }

let turnstileScriptLoaded = false

function loadTurnstile(): Promise<void> {
  if (turnstileScriptLoaded) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src =
      'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__realchatTurnstileOnLoad'
    script.async = true
    script.onerror = reject
    document.head.appendChild(script)
    script.onload = () => resolve()
  })
}

declare global {
  interface Window {
    __realchatTurnstileOnLoad?: () => void
    turnstile?: {
      render: (selector: string, opts: any) => number
      reset: (widgetId: number) => void
    }
  }
}

/** A "pick several" question: tap to toggle, then send them together. */
function MultiOptionPicker({
  options,
  active,
  optionCls,
  primary,
  sendLabel,
  onSend,
}: {
  options: string[]
  active: boolean
  optionCls: string
  primary: string
  sendLabel: string
  onSend: (picked: string[]) => void
}) {
  const [picked, setPicked] = useState<string[]>([])
  const toggle = (o: string) =>
    setPicked((prev) => (prev.includes(o) ? prev.filter((p) => p !== o) : [...prev, o]))
  return (
    <div className="mt-2">
      <div className="flex flex-wrap gap-2">
        {options.map((o) => {
          const on = picked.includes(o)
          return (
            <button
              key={o}
              type="button"
              aria-pressed={on}
              disabled={!active}
              onClick={() => toggle(o)}
              className={`${optionCls} disabled:cursor-default disabled:opacity-40`}
              style={on ? { borderColor: primary, backgroundColor: primary, color: '#ffffff' } : { borderColor: primary, color: primary }}
            >
              {on ? '✓ ' : ''}
              {o}
            </button>
          )
        })}
      </div>
      {active && (
        <button
          type="button"
          disabled={picked.length === 0}
          // Keep the visitor's tap order out of it: send in the question's order.
          onClick={() => onSend(options.filter((o) => picked.includes(o)))}
          className="mt-2 rounded-full px-4 py-1.5 text-xs font-medium text-white disabled:opacity-40"
          style={{ backgroundColor: primary }}
        >
          {sendLabel}
          {picked.length > 0 ? ` (${picked.length})` : ''}
        </button>
      )}
    </div>
  )
}

function renderMessage(
  m: ChatMessageType,
  i: number,
  isUser: boolean,
  bubbleCls: string,
  optionCls: string,
  onSelectOption: (option: string | string[]) => void,
  onBookSlot: () => void,
  onRestartChat: () => void,
  requestHandoff: () => void,
  bookingEnabled: boolean,
  handoffEnabled: boolean,
  strings: any,
  primary: string,
  active: boolean
) {
  return (
    <div key={i} className={isUser ? 'flex justify-end' : 'flex justify-start'}>
      <div
        className={bubbleCls}
        style={isUser ? { backgroundColor: primary, color: '#ffffff' } : undefined}
      >
        {m.content}
        {m.role === 'assistant' && m.options && m.options.length > 0 && (
          m.multiple ? (
            <MultiOptionPicker
              options={m.options}
              active={active}
              optionCls={optionCls}
              primary={primary}
              sendLabel={strings.sendPicked || 'Send'}
              onSend={onSelectOption}
            />
          ) : (
            <div className="flex flex-wrap gap-2 mt-2">
              {m.options.map((o: string, j: number) => (
                <button
                  key={j}
                  type="button"
                  // Only the question being asked now can be answered; earlier
                  // ones stay visible but can't send an answer to the wrong step.
                  disabled={!active}
                  onClick={() => onSelectOption(o)}
                  className={`${optionCls} disabled:cursor-default disabled:opacity-40`}
                  style={{ borderColor: primary, color: primary }}
                >
                  {o}
                </button>
              ))}
            </div>
          )
        )}
        {m.role === 'assistant' && m.widget === 'chat-ended' && (
          <div className="mt-3 flex gap-2">
            {bookingEnabled && (
              <button type="button" onClick={onBookSlot} className="px-3 py-1.5 text-xs rounded border border-neutral-300 hover:bg-neutral-50">
                {strings.bookAVisit || 'Book a visit'}
              </button>
            )}
            {handoffEnabled && (
              <button type="button" onClick={requestHandoff} className="px-3 py-1.5 text-xs rounded border border-neutral-300 hover:bg-neutral-50">
                {strings.talkToAPerson || 'Talk to a person'}
              </button>
            )}
            <button type="button" onClick={onRestartChat} className="px-3 py-1.5 text-xs rounded border border-neutral-300 hover:bg-neutral-50">
              {strings.noThanks || 'No thanks'}
            </button>
          </div>
        )}
        {m.role === 'assistant' && m.createdAt && (
          <div className="text-[10px] text-neutral-400 mt-0.5 self-end">
            {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </div>
        )}
      </div>
    </div>
  )
}

export default function ChatWidget({ publicKey, pageUrl, utm, referrer, gclid, fbclid, lang }: Props) {
  const {
    botOpened, onOpenChatBot, handleSendMessage, onSelectOption, onBookSlot, onRestartChat,
    onChats, onAiTyping, currentBot, loading, config, sessionToken,
    consentGiven, consentPending, currentStepKey, requestHandoff, status, acceptConsent,
    sendMessage, sendQuestion, errors, turnstileSiteKey, turnstileResetSignal,
    onTurnstileToken, onTurnstileExpired, onTurnstileError, retrySession,
    flow, locale, realtimeConnected, realtimeAvailable,
    bookingOpen, bookingLoading, bookingError, bookingSlots, bookingSelected,
    bookingSubmitting, bookingConfirmed, closeBooking, selectBookingSlot, submitBooking, bookingVisitor,
    bookingVideoOffered, bookingTimezone,
    openBooking, startFlow, startMenuVisible, callbackOffered, callbackSubmitting, requestCallback,
  } = useChatBot({ publicKey, pageUrl, utm, referrer, gclid, fbclid, locale: lang })

  const brand = config?.brand
  const domainName = config?.domain.name || 'Business'
  const botName = brand?.name || domainName || 'Assistant'
  const welcome = brand?.welcomeMessage || currentBot?.welcomeMessage || 'Hi! How can we help you today?'
  const position = brand?.position === 'BOTTOM_LEFT' ? 'BOTTOM_LEFT' : 'BOTTOM_RIGHT'
  const primary = brand?.primaryColor || '#0f172a'
  const textColor = brand?.textColor || '#ffffff'
  const avatarUrl = brand?.avatarUrl
  const defaultLocale: Lang = (lang || config?.domain.defaultLocale || 'en') as Lang
  const strings = getStrings(defaultLocale)
  const isRTL = defaultLocale === 'ar'
  const handoffEnabled = config?.features.handoff !== false
  const bookingEnabled = config?.features.booking !== false
  const consentRequired = !consentGiven
  const bookingSlotOpen = bookingOpen && !bookingSelected && !bookingConfirmed

  const [turnstileWidgetId, setTurnstileWidgetId] = useState<number | null>(null)
  const [bookingName, setBookingName] = useState('')
  const [bookingEmail, setBookingEmail] = useState('')
  const [bookingPhone, setBookingPhone] = useState('')
  const [editingDetails, setEditingDetails] = useState(false)
  const [bookingVideo, setBookingVideo] = useState(false)
  // Known details from the chat fill the form; the visitor can still change them.
  const [prefilledFor, setPrefilledFor] = useState<typeof bookingVisitor | null>(null)
  if (prefilledFor !== bookingVisitor) {
    setPrefilledFor(bookingVisitor)
    setBookingName(bookingVisitor.name ?? '')
    setBookingEmail(bookingVisitor.email ?? '')
    setBookingPhone(bookingVisitor.phone ?? '')
    setEditingDetails(false)
  }
  // Name and a way to reach them are enough to book without a form.
  const knowsVisitor = Boolean(bookingVisitor.name && (bookingVisitor.phone || bookingVisitor.email))
  const showDetailsForm = !knowsVisitor || editingDetails
  const detailsComplete = Boolean(bookingName.trim() && (bookingPhone.trim() || bookingEmail.trim()))
  const [callbackName, setCallbackName] = useState('')
  const [callbackPhone, setCallbackPhone] = useState('')
  const questionnaireAvailable = flow.length > 0
  const inputRef = useRef<HTMLInputElement | null>(null)
  const expanded = botOpened
  const launcherSideCls = position === 'BOTTOM_LEFT' ? 'left-4' : 'right-4'
  const launcherLabelCls = `absolute -top-6 ${position === 'BOTTOM_LEFT' ? 'left-0' : 'right-0'} whitespace-nowrap text-[11px] font-medium bg-black/80 text-white px-2 py-1 rounded`
  const side = position === 'BOTTOM_LEFT' ? 'left' : 'right'
  const winPosStyle: React.CSSProperties = { position: 'fixed', bottom: '4px', [side]: '4px' }

  // Turnstile: load only after config supplies site key.
  // After obtaining a token, create the session with the token.
  useEffect(() => {
    if (!turnstileSiteKey || turnstileWidgetId !== null) return
    loadTurnstile()
      .then(() => {
        const container = document.createElement('div')
        container.id = 'realchat-turnstile-widget'
        document.body.appendChild(container)
        let widgetId: number | null = null
        widgetId = (window as any).turnstile.render(container, {
          sitekey: turnstileSiteKey,
          size: 'invisible',
          callback: (token: string) => onTurnstileToken(token),
          'error-callback': () => {
            onTurnstileError()
            if (widgetId !== null) (window as any).turnstile?.reset(widgetId)
          },
          'expired-callback': () => {
            onTurnstileExpired()
            if (widgetId !== null) (window as any).turnstile?.reset(widgetId)
          },
        })
        setTurnstileWidgetId(widgetId)
      })
      .catch(() => {
        // The session orchestrator will never create without a token, so surface
        // the failure instead of silently proceeding.
        onTurnstileError()
      })
  }, [turnstileSiteKey, turnstileWidgetId, onTurnstileToken, onTurnstileError, onTurnstileExpired])

  // Reset Turnstile after the server rejects a token so a fresh one is issued.
  useEffect(() => {
    if (turnstileWidgetId === null || turnstileResetSignal === 0) return
    ;(window as any).turnstile?.reset(turnstileWidgetId)
  }, [turnstileResetSignal, turnstileWidgetId])

  // The question being asked now: the newest bot message with options, while
  // the visitor has not answered it yet and the questionnaire is still on.
  let activeOptionsIndex = -1
  for (let i = onChats.length - 1; i >= 0; i--) {
    const m = onChats[i] as ChatMessageType
    if (m.role === 'user') break
    if (m.options?.length) { activeOptionsIndex = i; break }
  }
  if (!currentStepKey || status !== 'BOT') activeOptionsIndex = -1

  // Keep the newest message in view as the conversation grows.
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const lastMessage = onChats[onChats.length - 1]
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [onChats.length, lastMessage?.widget, onAiTyping, errors, startMenuVisible, callbackOffered, expanded])

  if (botOpened && consentRequired) {
    return (
      <div
        dir={isRTL ? 'rtl' : 'ltr'}
        className="fixed inset-0 z-[2147483647] flex flex-col h-screen w-screen max-w-none"
        style={{ backgroundColor: primary, color: textColor }}
      >
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
          {avatarUrl ? (
            <img src={avatarUrl} alt={botName} className="w-16 h-16 rounded-full mb-4 object-cover" />
          ) : (
            <div className="w-12 h-12 rounded-full bg-white/10 flex items-center justify-center mb-4">
              <span className="font-bold text-sm">{botName.slice(0, 2)}</span>
            </div>
          )}
          <h2 className="text-lg font-bold mb-2">{botName}</h2>
          <p className="text-sm mb-6 opacity-90 max-w-md">{brand?.consentText || 'By continuing you agree to our terms.'}</p>
          {errors && <p className="text-sm mb-4 text-red-400">{errors}</p>}
          <div className="flex flex-col sm:flex-row gap-3 w-full max-w-sm">
            <Button
              onClick={() => void acceptConsent()}
              className="flex-1"
              disabled={loading || !sessionToken || consentPending}
            >
              {loading || consentPending ? '…' : strings.startChat}
            </Button>
            <Button variant="outline" onClick={onOpenChatBot} className="flex-1">
              {strings.noThanks || 'No thanks'}
            </Button>
          </div>
          {!sessionToken && !loading && (
            <Button variant="outline" onClick={retrySession} className="mt-3">
              Retry
            </Button>
          )}
          {brand?.showPoweredBy !== false && (
            <p className="mt-6 text-[10px] opacity-60">Powered by RealChat</p>
          )}
        </div>
      </div>
    )
  }

  const bubbleCls = (isUser: boolean) =>
    isUser
      ? 'max-w-[80%] px-4 py-3 rounded-2xl text-sm leading-relaxed text-white rounded-tr-xs shadow-sm'
      : 'max-w-[80%] px-4 py-3 rounded-2xl text-sm leading-relaxed bg-[#F3F4F6] text-[#18181B] rounded-tl-xs shadow-sm border border-neutral-200/40'

  const optionCls = 'px-3 py-1.5 text-xs font-medium rounded-xl border bg-white hover:bg-neutral-100 transition-colors cursor-pointer'

  return (
    <>
      <div
        className={`fixed z-[2147483647] cursor-pointer select-none ${launcherSideCls} bottom-4 ${expanded ? 'w-[460px] h-[660px]' : 'w-12 h-12'} transition-all duration-300 ease-out flex items-center justify-center ${!expanded ? 'rounded-full' : 'rounded-2xl'} shadow-2xl`}
        style={{ backgroundColor: expanded ? '#ffffff' : primary, color: expanded ? '#0f172a' : textColor }}
        onClick={onOpenChatBot}
      >
        {!expanded && (
          <div className="relative w-10 h-10 rounded-full flex items-center justify-center">
            {avatarUrl ? (
              <img src={avatarUrl} alt={botName} className="w-full h-full rounded-full object-cover border-2 border-white" />
            ) : (
              <div className="w-full h-full rounded-full flex items-center justify-center bg-white/20 border border-white/30">
                <span className="font-bold text-xs">{botName.slice(0, 1)}</span>
              </div>
            )}
            <div className="absolute right-0 bottom-0 w-2.5 h-2.5 rounded-full bg-emerald-500 border-2 border-white animate-pulse" />
          </div>
        )}
        {brand?.launcherLabel && !expanded && (
          <span className={launcherLabelCls}>{brand.launcherLabel}</span>
        )}
        {expanded && (
          <button type="button" className="absolute right-2 top-2 p-1.5 rounded hover:bg-black/10" onClick={(e) => { e.stopPropagation(); onOpenChatBot() }} title="Close">
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <SlotPickerDrawer
        open={expanded && bookingSlotOpen}
        onOpenChange={(next) => {
          if (!next) closeBooking()
        }}
        slots={bookingSlots}
        loading={bookingLoading}
        error={bookingError}
        timezone={bookingTimezone || config?.domain.timezone}
        onSelectSlot={(slot) => selectBookingSlot(slot)}
        onRetry={openBooking}
      />

      {expanded && bookingOpen && (bookingSelected || bookingConfirmed) && (
        <div dir={isRTL ? 'rtl' : 'ltr'} className="fixed z-[2147483647] w-[460px] h-[660px] max-w-[92vw] max-h-[92vh] flex flex-col" style={winPosStyle}>
          <div className="flex flex-col h-full border border-neutral-200/80 shadow-2xl rounded-2xl overflow-hidden bg-white">
            <div className="px-4 py-3 flex items-center gap-3 border-b border-neutral-200/80 shrink-0">
              <button type="button" onClick={closeBooking} className="p-1.5 rounded hover:bg-neutral-100" title="Back">
                <X className="w-4 h-4" />
              </button>
              <div className="flex-1 min-w-0">
                <span className="font-bold text-sm text-neutral-900">
                  {bookingConfirmed ? 'Appointment booked' : 'Your details'}
                </span>
                <p className="text-[10.5px] text-neutral-600">
                  {bookingConfirmed ? (bookingConfirmed.emailed ? 'A confirmation email is on its way' : 'Our team will confirm with you') : 'Confirm your booking'}
                </p>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              {bookingConfirmed ? (
                <div className="flex flex-col items-center justify-center h-full text-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center text-xl">✓</div>
                  <h3 className="font-bold text-sm text-neutral-900">{bookingConfirmed.video ? 'Your video call is booked!' : "You're booked!"}</h3>
                  <p className="text-[12.5px] text-neutral-600">
                    {bookingConfirmed.dateLocal} at {bookingConfirmed.startLocal}
                    {bookingConfirmed.timezone ? ` (${bookingConfirmed.timezone})` : ''}
                  </p>
                  {bookingConfirmed.officeLocal && <p className="text-[11.5px] text-neutral-500">{bookingConfirmed.officeLocal}</p>}
                  <button type="button" onClick={closeBooking} className="mt-2 px-4 py-2 rounded-xl bg-black text-white text-xs font-semibold">
                    Done
                  </button>
                </div>
              ) : bookingSelected ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    void submitBooking(
                      showDetailsForm
                        ? { name: bookingName.trim(), email: bookingEmail.trim(), phone: bookingPhone.trim(), video: bookingVideo }
                        : { video: bookingVideo }
                    )
                  }}
                  className="flex flex-col gap-3"
                >
                  <div className="rounded-xl border p-3 bg-neutral-50">
                    <p className="text-[11px] text-neutral-500">Selected time</p>
                    <p className="text-sm font-semibold text-neutral-900">
                      {bookingSelected.dateLocal} · {bookingSelected.startLocal}–{bookingSelected.endLocal}
                    </p>
                    {bookingSelected.officeLocal && (
                      <p className="text-[11px] text-neutral-500">Your time · {bookingSelected.officeLocal}</p>
                    )}
                  </div>
                  {bookingVideoOffered && (
                    <div role="radiogroup" aria-label="How would you like to see it?" className="grid grid-cols-2 gap-2">
                      {[
                        { video: false, label: 'Visit in person', hint: 'Come to the site or office' },
                        { video: true, label: 'Video call', hint: 'See it live from anywhere' },
                      ].map((o) => (
                        <button
                          key={o.label}
                          type="button"
                          role="radio"
                          aria-checked={bookingVideo === o.video}
                          onClick={() => setBookingVideo(o.video)}
                          className={`rounded-xl border p-2.5 text-left ${bookingVideo === o.video ? 'border-neutral-900 bg-neutral-900 text-white' : 'bg-white text-neutral-800'}`}
                        >
                          <span className="block text-xs font-semibold">{o.label}</span>
                          <span className={`block text-[11px] ${bookingVideo === o.video ? 'text-neutral-300' : 'text-neutral-500'}`}>{o.hint}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {showDetailsForm ? (
                    <>
                      <div>
                        <label htmlFor="booking-name" className="text-[11px] font-medium text-neutral-600">Full name</label>
                        <input id="booking-name" required autoComplete="name" value={bookingName} onChange={(e) => setBookingName(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm text-neutral-900 bg-white placeholder:text-neutral-400" placeholder="Your name" />
                      </div>
                      <div>
                        <label htmlFor="booking-phone" className="text-[11px] font-medium text-neutral-600">Phone or WhatsApp</label>
                        <input id="booking-phone" type="tel" inputMode="tel" autoComplete="tel" value={bookingPhone} onChange={(e) => setBookingPhone(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm text-neutral-900 bg-white placeholder:text-neutral-400" placeholder="0300 1234567" />
                      </div>
                      <div>
                        <label htmlFor="booking-email" className="text-[11px] font-medium text-neutral-600">Email {bookingPhone.trim() ? '(optional, for the confirmation)' : ''}</label>
                        <input id="booking-email" type="email" autoComplete="email" value={bookingEmail} onChange={(e) => setBookingEmail(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm text-neutral-900 bg-white placeholder:text-neutral-400" placeholder="name@example.com" />
                      </div>
                      {!detailsComplete && (
                        <p className="text-[11px] text-neutral-500">Your name and a phone number or email, so we can confirm the visit.</p>
                      )}
                    </>
                  ) : (
                    <div className="rounded-xl border p-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[11px] text-neutral-500">Booking for</p>
                        <p className="text-sm font-semibold text-neutral-900 truncate">{bookingVisitor.name}</p>
                        <p className="text-[12px] text-neutral-600 truncate">{[bookingVisitor.phone, bookingVisitor.email].filter(Boolean).join(' · ')}</p>
                      </div>
                      <button type="button" onClick={() => setEditingDetails(true)} className="text-[12px] font-medium underline underline-offset-2 text-neutral-700 shrink-0">
                        Change
                      </button>
                    </div>
                  )}
                  {bookingError && <p className="text-[12px] text-red-600">{bookingError}</p>}
                  <div className="flex gap-2 pt-1">
                    <button type="button" onClick={() => selectBookingSlot(null)} className="flex-1 px-3 py-2 rounded-xl border text-xs font-medium text-neutral-800">
                      Back
                    </button>
                    <button type="submit" disabled={bookingSubmitting || (showDetailsForm && !detailsComplete)} className="flex-1 px-3 py-2 rounded-xl bg-black text-white text-xs font-semibold disabled:opacity-50">
                      {bookingSubmitting ? 'Booking…' : 'Confirm'}
                    </button>
                  </div>
                </form>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {expanded && (!bookingOpen || bookingSlotOpen) && (
        <div dir={isRTL ? 'rtl' : 'ltr'} className="fixed z-[2147483647] w-[460px] h-[660px] max-w-[92vw] max-h-[92vh] flex flex-col" style={winPosStyle}>
          <div className="flex flex-col h-full border border-neutral-200/80 shadow-2xl rounded-2xl overflow-hidden bg-white">
            <div className="px-4 py-3 flex items-center gap-3 border-b border-neutral-200/80 shrink-0">
              <div className="w-9 h-9 rounded-full flex items-center justify-center overflow-hidden shrink-0 shadow-sm">
                {avatarUrl ? (
                  <img src={avatarUrl} alt={botName} className="w-full h-full object-cover" />
                ) : (
                  <span className="font-bold text-xs text-neutral-700">{botName.slice(0, 2)}</span>
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-sm text-neutral-900 truncate">{botName}</span>
                  {status === 'LIVE' && (
                    <span className="flex items-center gap-1 text-[10px] font-semibold text-emerald-600 bg-emerald-500/15 px-1.5 py-0.5 rounded-full border border-emerald-500/30">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" /> {strings.live || 'Live'}
                    </span>
                  )}
                </div>
                <p className="text-[10.5px] text-neutral-600 truncate mt-0.5">
                  {status === 'WAITING_AGENT'
                    ? 'Waiting for an agent…'
                    : status === 'LIVE'
                      ? 'Connected to an agent'
                      : status === 'CLOSED'
                        ? 'Conversation closed'
                        : realtimeAvailable && !realtimeConnected
                          ? 'Reconnecting…'
                          : strings.online || 'Online'}
                </p>
              </div>
              <div className="ml-auto flex items-center gap-1.5 opacity-70">
                {handoffEnabled && status === 'BOT' && (
                  <button type="button" onClick={requestHandoff} className="p-1.5 rounded hover:bg-neutral-100 text-neutral-600 transition-colors" title={strings.talkToAPerson || 'Talk to a person'}>
                    <User className="w-4 h-4" />
                  </button>
                )}
                <button type="button" className="p-1.5 rounded hover:bg-neutral-100 text-neutral-600" onClick={onOpenChatBot} title="Collapse">
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3 scroll-smooth relative">
              {loading && <div className="text-[12px] text-neutral-500">Loading…</div>}
              {!loading && onChats.length === 0 && (
                <div className="text-[12px] text-neutral-500 text-center mt-10">{welcome}</div>
              )}
              {onChats.map((m, i) => {
                const isUser = m.role === 'user'
                return renderMessage(
                  m as ChatMessageType,
                  i,
                  isUser,
                  bubbleCls(isUser),
                  optionCls,
                  onSelectOption,
                  () => onBookSlot('', ''),
                  () => onRestartChat(strings.noProblem),
                  requestHandoff,
                  bookingEnabled,
                  handoffEnabled,
                  strings,
                  primary,
                  i === activeOptionsIndex
                )
              })}
              {startMenuVisible && (
                <div className="flex justify-start" data-testid="start-menu">
                  <div className={bubbleCls(false)}>
                    {strings.startMenuPrompt}
                    <div className="mt-2 flex flex-col gap-2">
                      {questionnaireAvailable && (
                        <button type="button" onClick={() => void startFlow()} className={optionCls} style={{ borderColor: primary, color: primary }}>
                          {strings.findAProperty}
                        </button>
                      )}
                      {bookingEnabled && (
                        <button type="button" onClick={openBooking} className={optionCls} style={{ borderColor: primary, color: primary }}>
                          {strings.bookAVisit}
                        </button>
                      )}
                      {handoffEnabled && (
                        <button type="button" onClick={requestHandoff} className={optionCls} style={{ borderColor: primary, color: primary }}>
                          {strings.talkToAPerson}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
              {callbackOffered && (
                <form
                  className="flex justify-start"
                  aria-label={strings.callbackSubmit}
                  onSubmit={(e) => {
                    e.preventDefault()
                    const phone = callbackPhone.trim()
                    if (!phone) return
                    void requestCallback({ phone, name: callbackName.trim() || undefined })
                  }}
                >
                  <div className={`${bubbleCls(false)} w-full space-y-2`}>
                    <p>{strings.callbackPrompt}</p>
                    <Input aria-label={strings.callbackName} placeholder={strings.callbackName} value={callbackName} onChange={(e) => setCallbackName(e.target.value)} className="bg-white text-sm" />
                    <Input aria-label={strings.callbackPhone} placeholder="+92 300 0000000" type="tel" required value={callbackPhone} onChange={(e) => setCallbackPhone(e.target.value)} className="bg-white text-sm" />
                    <div className="flex gap-2">
                      <button type="submit" disabled={callbackSubmitting || !callbackPhone.trim()} className="flex-1 px-3 py-2 rounded-xl text-white text-xs font-semibold disabled:opacity-50" style={{ backgroundColor: primary }}>
                        {callbackSubmitting ? '…' : strings.callbackSubmit}
                      </button>
                      {bookingEnabled && (
                        <button type="button" onClick={openBooking} className="flex-1 px-3 py-2 rounded-xl border text-xs font-medium">
                          {strings.bookAVisit}
                        </button>
                      )}
                    </div>
                  </div>
                </form>
              )}
              {onAiTyping && (
                <div className="flex justify-start">
                  <div className="bg-[#F3F4F6] px-4 py-3 rounded-2xl rounded-tl-xs text-sm text-[#18181B]">{botName} is typing…</div>
                </div>
              )}
              {errors && <div role="alert" className="text-[12px] text-red-500 text-center">{errors}</div>}
            </div>

            {status === 'CLOSED' ? (
              <div className="px-4 py-3 border-t border-neutral-200/80 shrink-0 bg-white text-center text-[11.5px] text-neutral-500">
                This conversation is closed.
              </div>
            ) : (
              <div className="border-t border-neutral-200/80 shrink-0 bg-white">
                {status !== 'BOT' && (
                  <p className="px-4 pt-2 text-center text-[11px] text-neutral-500">
                    {status === 'LIVE'
                      ? 'An agent is handling this conversation.'
                      : 'A person will be with you shortly.'}
                  </p>
                )}
                <form onSubmit={(e) => { e.preventDefault(); const v = inputRef.current?.value?.trim() ?? ''; if (!v) return; if (inputRef.current) inputRef.current.value = ''; if (currentStepKey) { void sendMessage(v) } else { void sendQuestion(v) } }} className="px-4 py-3">
                  <div className="flex items-center gap-2 bg-neutral-50 rounded-full px-3 py-1.5 border border-neutral-200/60">
                    <Label htmlFor="widget-input" className="sr-only">{strings.send || 'Send message'}</Label>
                    <Input ref={inputRef} id="widget-input" placeholder={strings.placeholder || "Type your message…"} className="flex-1 bg-transparent text-[13px] text-neutral-900 placeholder:text-neutral-400 outline-none" disabled={!sessionToken || onAiTyping} />
                    <Button type="submit" size="sm" className="h-7 w-7 p-0 rounded-full flex items-center justify-center" style={{ backgroundColor: primary, color: '#ffffff' }} disabled={!sessionToken || onAiTyping}>
                      <Send className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </form>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
