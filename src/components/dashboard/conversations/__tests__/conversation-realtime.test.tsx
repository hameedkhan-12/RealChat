import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConversationRealtime } from '@/components/dashboard/conversations/conversation-realtime'
import {
  onGetChatMessages,
  onGetConversationState,
} from '@/actions/conversation'

const { handlersRef, connectedRef } = vi.hoisted(() => ({
  handlersRef: { current: {} as any },
  connectedRef: { current: true },
}))

vi.mock('@/hooks/dashboard/use-dashboard-pusher', () => ({
  useDashboardPusher: (_domainId: string, _roomId: string, handlers: any) => {
    handlersRef.current = handlers
    return { connected: connectedRef.current }
  },
}))

vi.mock('@/actions/conversation', () => ({
  onViewUnReadMessages: vi.fn(async () => undefined),
  onGetChatMessages: vi.fn(),
  onGetConversationState: vi.fn(),
}))

vi.mock('@/components/dashboard/conversations/conversation-transcript', () => ({
  ConversationTranscript: ({ messages }: { messages: any[] }) => (
    <div data-testid="transcript">
      {messages.map((m) => (
        <div key={m.id}>{m.message}</div>
      ))}
    </div>
  ),
}))

vi.mock('@/components/dashboard/conversations/message-composer', () => ({
  MessageComposer: () => <div data-testid="composer">composer</div>,
}))

const mineState = {
  id: 'room-1',
  status: 'LIVE' as const,
  assignedToUserId: 'agent-1',
  handoffRequestedAt: null,
  lastActivityAt: new Date(),
  assignedAgent: { id: 'agent-1', fullname: 'Agent' },
}

function renderRealtime(overrides: Record<string, any> = {}) {
  const props = {
    conversationId: 'room-1',
    domainId: 'domain-1',
    status: 'LIVE',
    assignedToUserId: 'agent-1',
    initialMessages: [] as any[],
    canCompose: true,
    onRoomStateChange: vi.fn(),
    onActivityChange: vi.fn(),
    ...overrides,
  }
  const utils = render(<ConversationRealtime {...props} />)
  return { props, ...utils }
}

describe('ConversationRealtime', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    handlersRef.current = {}
    connectedRef.current = true
    vi.mocked(onGetConversationState).mockResolvedValue({ ok: true, data: mineState } as any)
  })

  afterEach(() => {
    cleanup()
  })

  it('refetches authoritative state on room.updated instead of trusting the payload', async () => {
    const { props } = renderRealtime({ status: 'WAITING_AGENT', assignedToUserId: null })

    act(() => {
      handlersRef.current.onRoomUpdated({
        roomId: 'room-1',
        status: 'LIVE',
        assignedToUserId: 'agent-1',
      })
    })

    await waitFor(() => expect(onGetConversationState).toHaveBeenCalledWith('room-1'))
    await waitFor(() => expect(props.onRoomStateChange).toHaveBeenCalledWith(mineState))
  })

  it('ignores room updates for another conversation', () => {
    renderRealtime()

    act(() => {
      handlersRef.current.onRoomUpdated({
        roomId: 'room-2',
        status: 'LIVE',
        assignedToUserId: 'agent-2',
      })
    })

    expect(onGetConversationState).not.toHaveBeenCalled()
  })

  it('fetches and appends a new message once, even if the event is delivered twice', async () => {
    vi.mocked(onGetChatMessages).mockResolvedValue({
      ok: true,
      data: [
        {
          id: 'room-1',
          status: 'LIVE',
          lastActivityAt: new Date(),
          customer: null,
          message: [
            {
              id: 'msg-1',
              senderType: 'VISITOR',
              message: 'Hello there',
              createdAt: new Date().toISOString(),
              seen: false,
              senderUserId: null,
            },
          ],
          nextCursor: null,
        },
      ],
    } as any)

    renderRealtime()

    act(() => {
      handlersRef.current.onMessageCreated({ roomId: 'room-1', messageId: 'msg-1' })
      handlersRef.current.onMessageCreated({ roomId: 'room-1', messageId: 'msg-1' })
    })

    await waitFor(() => expect(screen.getByText('Hello there')).toBeTruthy())
    expect(onGetChatMessages).toHaveBeenCalledTimes(1)
    expect(screen.getAllByText('Hello there')).toHaveLength(1)
  })

  it('shows an error with a working retry when the message fetch fails', async () => {
    vi.mocked(onGetChatMessages)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue({
        ok: true,
        data: [
          {
            id: 'room-1',
            status: 'LIVE',
            lastActivityAt: new Date(),
            customer: null,
            message: [
              {
                id: 'msg-1',
                senderType: 'BOT',
                message: 'Recovered',
                createdAt: new Date().toISOString(),
                seen: false,
                senderUserId: null,
              },
            ],
            nextCursor: null,
          },
        ],
      } as any)

    renderRealtime()

    act(() => {
      handlersRef.current.onMessageCreated({ roomId: 'room-1', messageId: 'msg-1' })
    })
    await waitFor(() => expect(screen.getByText(/failed to load messages/i)).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /retry/i }))
    await waitFor(() => expect(screen.getByText('Recovered')).toBeTruthy())
  })

  it('disables the composer for CLOSED and shows the terminal message', () => {
    renderRealtime({ status: 'CLOSED', assignedToUserId: null, canCompose: false })
    expect(screen.queryByTestId('composer')).toBeNull()
    expect(screen.getByText(/this conversation is closed/i)).toBeTruthy()
  })

  it('shows the composer only for the assigned agent of a LIVE conversation', () => {
    renderRealtime({ status: 'LIVE', assignedToUserId: 'agent-1' })
    expect(screen.getByTestId('composer')).toBeTruthy()
  })

  it('hides the composer when another agent owns the LIVE conversation', () => {
    renderRealtime({ status: 'LIVE', assignedToUserId: 'agent-2', canCompose: false })
    expect(screen.queryByTestId('composer')).toBeNull()
    expect(screen.getByText(/not the assigned agent/i)).toBeTruthy()
  })

  it('shows a disconnected banner when realtime is offline', () => {
    connectedRef.current = false
    renderRealtime()
    expect(screen.getByText(/reconnecting for new messages/i)).toBeTruthy()
  })
})
