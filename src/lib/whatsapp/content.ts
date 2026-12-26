/**
 * WhatsApp message content: the pure, shared shapes for what a message
 * carries (text, media, location, contacts, interactive, reactions), the
 * parser for inbound webhook messages and the validator for outbound
 * interactive payloads. No server imports, so UI code can use the types.
 *
 * Interactive limits and payload shape adapted from ArnasDon/wacrm
 * (MIT, Copyright (c) 2026 Arnas Donauskas), see THIRD_PARTY_NOTICES.md.
 */

export const MEDIA_KINDS = ['image', 'video', 'audio', 'document', 'sticker'] as const
export type MediaKind = (typeof MEDIA_KINDS)[number]

export type MessageKind =
  | 'text'
  | MediaKind
  | 'location'
  | 'contacts'
  | 'interactive_reply'
  | 'button_reply'
  | 'interactive'
  | 'template'
  | 'unsupported'

export type MediaRef = {
  /** Meta media id (inbound). Fetched through the authenticated proxy. */
  id?: string
  /** Public https link (outbound sends by link). */
  link?: string
  mimeType?: string
  sha256?: string
  filename?: string
  /** Audio sent as a push-to-talk voice note. */
  voice?: boolean
}

export type LocationRef = {
  latitude: number
  longitude: number
  name?: string
  address?: string
}

export type ContactCard = { name: string; phones: string[] }

/** Machine transcript of an inbound voice note or audio file. */
export type VoiceTranscript =
  | { status: 'done'; text: string; language?: string; provider: string; durationMs?: number }
  | { status: 'failed'; reason: string; provider?: string }

/** What a ChatMessage stores in `metadata.content` beside its plain text. */
export type MessageContent = {
  kind: MessageKind
  /** Plain-text rendering: what search, notifications and the AI read. */
  text: string
  media?: MediaRef
  location?: LocationRef
  contacts?: ContactCard[]
  /** Audio only: what the buyer said, filled in after the message arrives. */
  transcript?: VoiceTranscript
  /** Id of the tapped button or list row (inbound replies). */
  replyId?: string
  /** Provider id of the message this one quotes. */
  contextMessageId?: string
  /** Template this message was sent from (outbound). */
  template?: { id: string; name: string; language: string }
  /** Click-to-WhatsApp ad that started the conversation. */
  referral?: { sourceType?: string; sourceId?: string; sourceUrl?: string; headline?: string; ctwaClid?: string }
}

/** Inbound webhook message, only the fields we read. */
export type InboundWhatsAppMessage = {
  id?: string
  type?: string
  text?: { body?: string }
  button?: { text?: string; payload?: string }
  interactive?: {
    type?: string
    button_reply?: { id?: string; title?: string }
    list_reply?: { id?: string; title?: string; description?: string }
    nfm_reply?: { name?: string; body?: string; response_json?: string }
  }
  image?: InboundMedia
  video?: InboundMedia
  audio?: InboundMedia & { voice?: boolean }
  document?: InboundMedia & { filename?: string }
  sticker?: InboundMedia & { animated?: boolean }
  location?: { latitude?: number; longitude?: number; name?: string; address?: string }
  contacts?: Array<{ name?: { formatted_name?: string }; phones?: Array<{ phone?: string; wa_id?: string }> }>
  reaction?: { message_id?: string; emoji?: string }
  context?: { id?: string; from?: string }
  referral?: {
    source_type?: string
    source_id?: string
    source_url?: string
    headline?: string
    ctwa_clid?: string
  }
}

type InboundMedia = { id?: string; mime_type?: string; sha256?: string; caption?: string }

export type ParsedInbound =
  | { type: 'message'; content: MessageContent }
  | { type: 'reaction'; targetMessageId: string; emoji: string }
  | { type: 'ignored' }

const MAX_TEXT = 4000
const clip = (value: string | undefined, max = 200) => (value ?? '').trim().slice(0, max) || undefined
const MEDIA_ID = /^\d{1,32}$/

function mediaLabel(kind: MediaKind, voice?: boolean): string {
  if (kind === 'audio') return voice ? '[Voice message]' : '[Audio]'
  return `[${kind[0].toUpperCase()}${kind.slice(1)}]`
}

/**
 * Normalizes one inbound message. Every user-visible type becomes a message
 * with a plain-text rendering; reactions are returned separately because
 * they change an existing message instead of adding one.
 */
export function parseInboundMessage(message: InboundWhatsAppMessage): ParsedInbound {
  const type = message.type ?? 'text'
  const base: Pick<MessageContent, 'contextMessageId' | 'referral'> = {}
  if (message.context?.id) base.contextMessageId = message.context.id
  if (message.referral) {
    base.referral = {
      sourceType: clip(message.referral.source_type, 40),
      sourceId: clip(message.referral.source_id, 100),
      sourceUrl: clip(message.referral.source_url, 500),
      headline: clip(message.referral.headline),
      ctwaClid: clip(message.referral.ctwa_clid, 200),
    }
  }
  const done = (content: Omit<MessageContent, 'contextMessageId' | 'referral'>): ParsedInbound => ({
    type: 'message',
    content: { ...content, text: content.text.slice(0, MAX_TEXT), ...base },
  })

  switch (type) {
    case 'text': {
      const text = message.text?.body?.trim()
      return text ? done({ kind: 'text', text }) : { type: 'ignored' }
    }
    case 'button': {
      // Quick-reply button on a template.
      const text = message.button?.text?.trim()
      return text
        ? done({ kind: 'button_reply', text, replyId: clip(message.button?.payload, 256) })
        : { type: 'ignored' }
    }
    case 'interactive': {
      const i = message.interactive
      const reply = i?.button_reply ?? i?.list_reply
      if (reply?.title) {
        return done({ kind: 'interactive_reply', text: reply.title.trim(), replyId: clip(reply.id, 256) })
      }
      if (i?.nfm_reply) {
        return done({ kind: 'interactive_reply', text: i.nfm_reply.body?.trim() || '[Form response]' })
      }
      return { type: 'ignored' }
    }
    case 'image':
    case 'video':
    case 'audio':
    case 'document':
    case 'sticker': {
      const media = message[type] as (InboundMedia & { filename?: string; voice?: boolean }) | undefined
      if (!media?.id || !MEDIA_ID.test(media.id)) return { type: 'ignored' }
      const caption = media.caption?.trim()
      const filename = clip(media.filename, 240)
      return done({
        kind: type,
        text: caption || (type === 'document' && filename ? `[Document] ${filename}` : mediaLabel(type, media.voice)),
        media: {
          id: media.id,
          mimeType: clip(media.mime_type, 100),
          sha256: clip(media.sha256, 100),
          ...(filename ? { filename } : {}),
          ...(media.voice ? { voice: true } : {}),
        },
      })
    }
    case 'location': {
      const loc = message.location
      if (typeof loc?.latitude !== 'number' || typeof loc?.longitude !== 'number') return { type: 'ignored' }
      const location: LocationRef = {
        latitude: loc.latitude,
        longitude: loc.longitude,
        name: clip(loc.name),
        address: clip(loc.address, 500),
      }
      const label = [location.name, location.address].filter(Boolean).join(', ')
      return done({ kind: 'location', text: `[Location] ${label || `${loc.latitude}, ${loc.longitude}`}`, location })
    }
    case 'contacts': {
      const contacts = (message.contacts ?? []).slice(0, 10).map((c) => ({
        name: clip(c.name?.formatted_name) ?? 'Contact',
        phones: (c.phones ?? []).map((p) => clip(p.phone ?? p.wa_id, 40)).filter((p): p is string => !!p).slice(0, 5),
      }))
      if (!contacts.length) return { type: 'ignored' }
      return done({ kind: 'contacts', text: `[Contact] ${contacts.map((c) => c.name).join(', ')}`, contacts })
    }
    case 'reaction': {
      const target = message.reaction?.message_id?.trim()
      if (!target) return { type: 'ignored' }
      // An empty emoji removes the reaction.
      return { type: 'reaction', targetMessageId: target, emoji: (message.reaction?.emoji ?? '').slice(0, 16) }
    }
    case 'system':
      return { type: 'ignored' }
    default:
      // `unsupported`, `unknown`, polls, orders...: keep a visible trace so the
      // agent knows the customer sent something.
      return done({ kind: 'unsupported', text: '[Unsupported message type]' })
  }
}

// ---------------------------------------------------------------------------
// Outbound interactive messages
// ---------------------------------------------------------------------------

/** Meta's hard limits for reply-button and list messages. */
export const INTERACTIVE_LIMITS = {
  maxButtons: 3,
  buttonTitleMaxLength: 20,
  maxListSections: 10,
  maxListRowsTotal: 10,
  listRowTitleMaxLength: 24,
  listRowDescriptionMaxLength: 72,
  listButtonLabelMaxLength: 20,
  idMaxLength: 256,
  bodyMaxLength: 1024,
  footerMaxLength: 60,
  headerTextMaxLength: 60,
} as const

export type InteractiveButtonsPayload = {
  kind: 'buttons'
  body: string
  header?: string
  footer?: string
  buttons: Array<{ id: string; title: string }>
}

export type InteractiveListPayload = {
  kind: 'list'
  body: string
  header?: string
  footer?: string
  buttonLabel: string
  sections: Array<{ title?: string; rows: Array<{ id: string; title: string; description?: string }> }>
}

export type InteractivePayload = InteractiveButtonsPayload | InteractiveListPayload

const L = INTERACTIVE_LIMITS

/** Returns an error code, or null when the payload is sendable. */
export function validateInteractive(p: InteractivePayload): string | null {
  if (!p.body?.trim()) return 'INTERACTIVE_BODY_REQUIRED'
  if (p.body.length > L.bodyMaxLength) return 'INTERACTIVE_BODY_TOO_LONG'
  if (p.header && p.header.length > L.headerTextMaxLength) return 'INTERACTIVE_HEADER_TOO_LONG'
  if (p.footer && p.footer.length > L.footerMaxLength) return 'INTERACTIVE_FOOTER_TOO_LONG'

  const ids = new Set<string>()
  const checkId = (id: string) => {
    if (!id?.trim() || id.length > L.idMaxLength) return 'INTERACTIVE_ID_INVALID'
    if (ids.has(id)) return 'INTERACTIVE_ID_DUPLICATE'
    ids.add(id)
    return null
  }

  if (p.kind === 'buttons') {
    if (!p.buttons?.length || p.buttons.length > L.maxButtons) return 'INTERACTIVE_BUTTON_COUNT'
    for (const b of p.buttons) {
      const err = checkId(b.id)
      if (err) return err
      if (!b.title?.trim() || b.title.length > L.buttonTitleMaxLength) return 'INTERACTIVE_BUTTON_TITLE'
    }
    return null
  }

  if (!p.buttonLabel?.trim() || p.buttonLabel.length > L.listButtonLabelMaxLength) return 'INTERACTIVE_LIST_LABEL'
  if (!p.sections?.length || p.sections.length > L.maxListSections) return 'INTERACTIVE_LIST_SECTIONS'
  const rows = p.sections.flatMap((s) => s.rows ?? [])
  if (!rows.length || rows.length > L.maxListRowsTotal) return 'INTERACTIVE_LIST_ROWS'
  // Meta requires a title on every section once there is more than one.
  if (p.sections.length > 1 && p.sections.some((s) => !s.title?.trim())) return 'INTERACTIVE_SECTION_TITLE'
  for (const r of rows) {
    const err = checkId(r.id)
    if (err) return err
    if (!r.title?.trim() || r.title.length > L.listRowTitleMaxLength) return 'INTERACTIVE_ROW_TITLE'
    if (r.description && r.description.length > L.listRowDescriptionMaxLength) return 'INTERACTIVE_ROW_DESCRIPTION'
  }
  return null
}

/** Graph API `interactive` object for a validated payload. */
export function toGraphInteractive(p: InteractivePayload): Record<string, unknown> {
  const common = {
    ...(p.header ? { header: { type: 'text', text: p.header } } : {}),
    body: { text: p.body },
    ...(p.footer ? { footer: { text: p.footer } } : {}),
  }
  if (p.kind === 'buttons') {
    return {
      type: 'button',
      ...common,
      action: { buttons: p.buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })) },
    }
  }
  return {
    type: 'list',
    ...common,
    action: {
      button: p.buttonLabel,
      sections: p.sections.map((s) => ({
        ...(s.title ? { title: s.title } : {}),
        rows: s.rows.map((r) => ({ id: r.id, title: r.title, ...(r.description ? { description: r.description } : {}) })),
      })),
    },
  }
}

/** Plain-text rendering of an outbound interactive message. */
export function interactiveText(p: InteractivePayload): string {
  const options = p.kind === 'buttons' ? p.buttons.map((b) => b.title) : p.sections.flatMap((s) => s.rows.map((r) => r.title))
  return `${p.body}\n${options.map((o) => `• ${o}`).join('\n')}`
}

/** Returns message metadata with one side's reaction set (or removed when empty). */
export function withReaction(
  metadata: unknown,
  side: 'customer' | 'agent',
  emoji: string
): Record<string, unknown> {
  const base = (metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}) as Record<
    string,
    unknown
  >
  const reactions = { ...((base.reactions as Record<string, string> | undefined) ?? {}) }
  if (emoji) reactions[side] = emoji
  else delete reactions[side]
  return { ...base, reactions }
}
