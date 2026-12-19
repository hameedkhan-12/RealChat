import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConversationTranscript, type TranscriptMessage } from '@/components/dashboard/conversations/conversation-transcript'
import { MessageComposer } from '@/components/dashboard/conversations/message-composer'
import { onGetWhatsAppComposer, onOwnerSendMessage } from '@/actions/conversation'

vi.mock('@/actions/conversation', () => ({
  onViewUnReadMessages: vi.fn(async () => undefined),
  onGetWhatsAppComposer: vi.fn(),
  onOwnerSendMessage: vi.fn(),
}))

const at = new Date('2026-12-13T10:00:00Z')
const msg = (fields: Partial<TranscriptMessage>): TranscriptMessage => ({
  id: crypto.randomUUID(),
  senderType: 'VISITOR',
  message: '',
  createdAt: at,
  seen: true,
  senderUserId: null,
  ...fields,
})

const template = {
  id: 'tpl-1',
  name: 'visit_reminder',
  language: 'en_US',
  category: 'UTILITY',
  parameterFormat: 'POSITIONAL',
  components: [{ type: 'BODY', text: 'Hi {{1}}, see you on {{2}}.' }],
  needs: { header: { kind: 'none' }, body: ['1', '2'], buttons: [] },
}

afterEach(() => cleanup())

describe('ConversationTranscript with WhatsApp content', () => {
  it('renders media through the room-bound proxy, locations, templates and quotes', () => {
    render(
      <ConversationTranscript
        roomId="room-9"
        assignedAgentId={null}
        messages={[
          msg({ message: 'Price list?', providerMessageId: 'wamid.q' }),
          msg({ message: 'Front view', kind: 'image', content: { kind: 'image', text: 'Front view', media: { id: '4242' } } }),
          msg({
            message: '[Location] Site office',
            kind: 'location',
            content: { kind: 'location', text: '[Location] Site office', location: { latitude: 24.8, longitude: 67, name: 'Site office' } },
          }),
          msg({
            senderType: 'AGENT',
            message: 'Hi Sara',
            kind: 'template',
            content: { kind: 'template', text: 'Hi Sara', template: { id: 't', name: 'welcome', language: 'en' }, contextMessageId: 'wamid.q' },
          }),
        ]}
      />
    )
    expect(screen.getByAltText('Front view').getAttribute('src')).toBe('/api/whatsapp/media/4242?roomId=room-9')
    expect(screen.getByText('Site office').closest('a')?.getAttribute('href')).toBe('https://www.google.com/maps?q=24.8,67')
    expect(screen.getByText(/Template · welcome/)).toBeTruthy()
    // The quote shows the text of the quoted message.
    expect(screen.getAllByText('Price list?')).toHaveLength(2)
  })

  it('shows reactions and lets the agent react and reply', () => {
    const onReact = vi.fn()
    const onReply = vi.fn()
    const target = msg({ message: 'Is it available?', providerMessageId: 'wamid.a', reactions: { customer: '❤️', agent: '👍' } })
    render(<ConversationTranscript roomId="r" assignedAgentId={null} messages={[target]} onReact={onReact} onReply={onReply} />)
    expect(screen.getByTitle('Customer reaction').textContent).toBe('❤️')
    fireEvent.click(screen.getByLabelText('React 🙏'))
    expect(onReact).toHaveBeenCalledWith(target, '🙏')
    // Tapping the current reaction removes it.
    fireEvent.click(screen.getByLabelText('React 👍'))
    expect(onReact).toHaveBeenLastCalledWith(target, '')
    fireEvent.click(screen.getByLabelText('Reply to this message'))
    expect(onReply).toHaveBeenCalledWith(target)
  })
})

describe('MessageComposer for WhatsApp', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(onOwnerSendMessage).mockResolvedValue({ ok: true, data: { message: [], whatsapp: { accepted: true } } } as never)
  })

  it('allows only templates once the 24h window has closed and sends one', async () => {
    vi.mocked(onGetWhatsAppComposer).mockResolvedValue({
      ok: true,
      data: { window: { open: false, closesAt: null }, templates: [template] },
    } as never)
    render(<MessageComposer conversationId="room-1" domainId="dom-1" channel="WHATSAPP" />)
    await screen.findByText(/24-hour window closed/)
    expect((screen.getByRole('tab', { name: 'Text' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'tpl-1' } })
    fireEvent.click(screen.getByText('Send'))
    expect(await screen.findByText('Fill in: body.1, body.2')).toBeTruthy()
    expect(onOwnerSendMessage).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Variable 1'), { target: { value: 'Sara' } })
    fireEvent.change(screen.getByLabelText('Variable 2'), { target: { value: 'Saturday' } })
    expect(screen.getByText('Hi Sara, see you on Saturday.')).toBeTruthy()
    fireEvent.click(screen.getByText('Send'))
    await waitFor(() =>
      expect(onOwnerSendMessage).toHaveBeenCalledWith('dom-1', 'room-1', '', {
        whatsapp: { type: 'template', templateId: 'tpl-1', params: { body: { '1': 'Sara', '2': 'Saturday' } } },
      })
    )
  })

  it('sends reply buttons and quotes the selected message inside the window', async () => {
    vi.mocked(onGetWhatsAppComposer).mockResolvedValue({
      ok: true,
      data: { window: { open: true, closesAt: new Date() }, templates: [] },
    } as never)
    const onSent = vi.fn()
    render(
      <MessageComposer
        conversationId="room-1"
        domainId="dom-1"
        channel="WHATSAPP"
        replyTo={{ id: 'msg-7', message: 'When can I visit?' }}
        onSent={onSent}
      />
    )
    expect(screen.getByText('When can I visit?')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Buttons' }))
    fireEvent.change(screen.getByPlaceholderText('Message above the buttons'), { target: { value: 'Pick a day' } })
    fireEvent.change(screen.getByPlaceholderText('Button 1'), { target: { value: 'Saturday' } })
    fireEvent.change(screen.getByPlaceholderText('Button 2'), { target: { value: 'Sunday' } })
    fireEvent.click(screen.getByText('Send'))
    await waitFor(() =>
      expect(onOwnerSendMessage).toHaveBeenCalledWith('dom-1', 'room-1', '', {
        whatsapp: {
          type: 'interactive',
          interactive: {
            kind: 'buttons',
            body: 'Pick a day',
            buttons: [
              { id: 'btn_1', title: 'Saturday' },
              { id: 'btn_2', title: 'Sunday' },
            ],
          },
        },
        replyToMessageId: 'msg-7',
      })
    )
    expect(onSent).toHaveBeenCalled()
  })

  it('keeps the plain text composer for website chats', () => {
    render(<MessageComposer conversationId="room-1" domainId="dom-1" />)
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(onGetWhatsAppComposer).not.toHaveBeenCalled()
  })
})
