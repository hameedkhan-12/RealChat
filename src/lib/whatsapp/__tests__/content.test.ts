import { describe, expect, it } from 'vitest'
import {
  interactiveText,
  parseInboundMessage,
  toGraphInteractive,
  validateInteractive,
  withReaction,
  type InteractivePayload,
} from '@/lib/whatsapp/content'

const message = (fields: Record<string, unknown>) => parseInboundMessage({ id: 'wamid.x', ...fields })

describe('parseInboundMessage', () => {
  it('keeps text and template quick-reply buttons', () => {
    expect(message({ type: 'text', text: { body: ' hi ' } })).toEqual({
      type: 'message',
      content: { kind: 'text', text: 'hi' },
    })
    expect(message({ type: 'button', button: { text: 'Yes', payload: 'YES' } })).toMatchObject({
      content: { kind: 'button_reply', text: 'Yes', replyId: 'YES' },
    })
    expect(message({ type: 'text', text: { body: '   ' } })).toEqual({ type: 'ignored' })
  })

  it('maps button and list replies to their title and id', () => {
    expect(
      message({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'b1', title: 'Book' } } })
    ).toMatchObject({ content: { kind: 'interactive_reply', text: 'Book', replyId: 'b1' } })
    expect(
      message({ type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'r2', title: '2 BHK' } } })
    ).toMatchObject({ content: { kind: 'interactive_reply', text: '2 BHK', replyId: 'r2' } })
  })

  it('stores media by id with a caption or a readable label', () => {
    expect(
      message({ type: 'image', image: { id: '123', mime_type: 'image/jpeg', sha256: 'abc', caption: 'Front view' } })
    ).toEqual({
      type: 'message',
      content: { kind: 'image', text: 'Front view', media: { id: '123', mimeType: 'image/jpeg', sha256: 'abc' } },
    })
    expect(message({ type: 'audio', audio: { id: '9', mime_type: 'audio/ogg', voice: true } })).toMatchObject({
      content: { kind: 'audio', text: '[Voice message]', media: { voice: true } },
    })
    expect(message({ type: 'document', document: { id: '7', filename: 'brochure.pdf' } })).toMatchObject({
      content: { kind: 'document', text: '[Document] brochure.pdf', media: { filename: 'brochure.pdf' } },
    })
    // A non-numeric id is never trusted as a media id.
    expect(message({ type: 'image', image: { id: '../etc' } })).toEqual({ type: 'ignored' })
  })

  it('renders locations and contact cards as text', () => {
    expect(
      message({ type: 'location', location: { latitude: 24.86, longitude: 67.0, name: 'Site office' } })
    ).toMatchObject({ content: { kind: 'location', text: '[Location] Site office', location: { latitude: 24.86 } } })
    expect(
      message({ type: 'contacts', contacts: [{ name: { formatted_name: 'Ali' }, phones: [{ phone: '+92300' }] }] })
    ).toMatchObject({ content: { kind: 'contacts', text: '[Contact] Ali', contacts: [{ name: 'Ali', phones: ['+92300'] }] } })
  })

  it('returns reactions separately and keeps unknown types visible', () => {
    expect(message({ type: 'reaction', reaction: { message_id: 'wamid.t', emoji: '👍' } })).toEqual({
      type: 'reaction',
      targetMessageId: 'wamid.t',
      emoji: '👍',
    })
    expect(message({ type: 'reaction', reaction: { message_id: 'wamid.t' } })).toMatchObject({ emoji: '' })
    expect(message({ type: 'unsupported' })).toMatchObject({ content: { kind: 'unsupported' } })
    expect(message({ type: 'system' })).toEqual({ type: 'ignored' })
  })

  it('carries quoted message ids and click-to-WhatsApp ad referrals', () => {
    const parsed = message({
      type: 'text',
      text: { body: 'Is this available?' },
      context: { id: 'wamid.q' },
      referral: { source_type: 'ad', source_id: '42', headline: 'Sea view flats', ctwa_clid: 'clid' },
    })
    expect(parsed).toMatchObject({
      content: { contextMessageId: 'wamid.q', referral: { sourceType: 'ad', sourceId: '42', ctwaClid: 'clid' } },
    })
  })
})

describe('interactive messages', () => {
  const buttons: InteractivePayload = {
    kind: 'buttons',
    body: 'Pick a time',
    footer: 'Reply anytime',
    buttons: [
      { id: 'am', title: 'Morning' },
      { id: 'pm', title: 'Evening' },
    ],
  }
  const list: InteractivePayload = {
    kind: 'list',
    body: 'Which unit?',
    buttonLabel: 'Units',
    sections: [{ rows: [{ id: 'u1', title: '2 BHK', description: '1,100 sq ft' }] }],
  }

  it('accepts payloads within Meta limits and rejects the rest', () => {
    expect(validateInteractive(buttons)).toBeNull()
    expect(validateInteractive(list)).toBeNull()
    expect(validateInteractive({ ...buttons, buttons: [...buttons.buttons, { id: 'x', title: 'x' }, { id: 'y', title: 'y' }] })).toBe(
      'INTERACTIVE_BUTTON_COUNT'
    )
    expect(validateInteractive({ ...buttons, buttons: [{ id: 'a', title: 'a' }, { id: 'a', title: 'b' }] })).toBe(
      'INTERACTIVE_ID_DUPLICATE'
    )
    expect(validateInteractive({ ...buttons, buttons: [{ id: 'a', title: 'x'.repeat(21) }] })).toBe(
      'INTERACTIVE_BUTTON_TITLE'
    )
    expect(
      validateInteractive({ ...list, sections: [{ rows: [{ id: 'a', title: 'a' }] }, { rows: [{ id: 'b', title: 'b' }] }] } as InteractivePayload)
    ).toBe('INTERACTIVE_SECTION_TITLE')
    expect(validateInteractive({ ...list, body: ' ' })).toBe('INTERACTIVE_BODY_REQUIRED')
  })

  it('maps to the Graph API shape and a text rendering', () => {
    expect(toGraphInteractive(buttons)).toEqual({
      type: 'button',
      body: { text: 'Pick a time' },
      footer: { text: 'Reply anytime' },
      action: {
        buttons: [
          { type: 'reply', reply: { id: 'am', title: 'Morning' } },
          { type: 'reply', reply: { id: 'pm', title: 'Evening' } },
        ],
      },
    })
    expect(toGraphInteractive(list)).toMatchObject({
      type: 'list',
      action: { button: 'Units', sections: [{ rows: [{ id: 'u1', title: '2 BHK', description: '1,100 sq ft' }] }] },
    })
    expect(interactiveText(buttons)).toBe('Pick a time\n• Morning\n• Evening')
  })
})

describe('withReaction', () => {
  it('sets and removes one side without touching the other or other metadata', () => {
    const set = withReaction({ channel: 'WHATSAPP', reactions: { agent: '✅' } }, 'customer', '👍')
    expect(set).toEqual({ channel: 'WHATSAPP', reactions: { agent: '✅', customer: '👍' } })
    expect(withReaction(set, 'customer', '')).toEqual({ channel: 'WHATSAPP', reactions: { agent: '✅' } })
    expect(withReaction(null, 'agent', '🔥')).toEqual({ reactions: { agent: '🔥' } })
  })
})
