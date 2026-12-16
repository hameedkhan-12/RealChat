import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConversationActions } from '@/components/dashboard/conversations/conversation-actions'
import {
  onTakeoverConversation,
  onCloseConversation,
  onReturnToBot,
} from '@/actions/conversation'

vi.mock('@/actions/conversation', () => ({
  onTakeoverConversation: vi.fn(),
  onCloseConversation: vi.fn(),
  onReturnToBot: vi.fn(),
}))

const baseProps = {
  conversationId: 'room-1',
  currentUserId: 'agent-1',
  role: 'AGENT' as const,
  onChanged: vi.fn(),
}

describe('ConversationActions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('offers takeover for WAITING_AGENT and refreshes after success', async () => {
    vi.mocked(onTakeoverConversation).mockResolvedValue({ ok: true, data: {} } as any)

    render(
      <ConversationActions {...baseProps} status="WAITING_AGENT" assignedToUserId={null} />,
    )

    fireEvent.click(screen.getByRole('button', { name: /take over/i }))

    await waitFor(() => expect(onTakeoverConversation).toHaveBeenCalledWith('room-1'))
    await waitFor(() => expect(baseProps.onChanged).toHaveBeenCalled())
  })

  it('offers takeover for BOT but never presents it as agent-owned', () => {
    render(<ConversationActions {...baseProps} status="BOT" assignedToUserId={null} />)
    expect(screen.getByRole('button', { name: /take over/i })).toBeTruthy()
    expect(screen.queryByText(/owned by another agent/i)).toBeNull()
  })

  it('shows a conflict message and refreshes authoritative state after a lost race', async () => {
    vi.mocked(onTakeoverConversation).mockResolvedValue({
      ok: false,
      error: 'TAKEOVER_CONFLICT',
      status: 409,
    } as any)

    render(
      <ConversationActions {...baseProps} status="WAITING_AGENT" assignedToUserId={null} />,
    )

    fireEvent.click(screen.getByRole('button', { name: /take over/i }))

    await waitFor(() =>
      expect(screen.getByText(/another agent has already taken over/i)).toBeTruthy(),
    )
    await waitFor(() => expect(baseProps.onChanged).toHaveBeenCalled())
  })

  it('shows the assigned agent for LIVE and lets the owner close the conversation', async () => {
    vi.mocked(onCloseConversation).mockResolvedValue({ ok: true, data: {} } as any)

    render(
      <ConversationActions
        conversationId="room-1"
        currentUserId="owner-1"
        role="OWNER"
        onChanged={vi.fn()}
        status="LIVE"
        assignedToUserId="agent-1"
      />,
    )

    expect(screen.getByText(/owner override/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /close conversation/i }))
    await waitFor(() => expect(onCloseConversation).toHaveBeenCalledWith('room-1'))
  })

  it('does not offer actions to an agent viewing another agent’s LIVE room', () => {
    render(
      <ConversationActions {...baseProps} status="LIVE" assignedToUserId="agent-2" />,
    )
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(/owned by another agent/i)).toBeTruthy()
  })

  it('disables all actions for a CLOSED conversation', () => {
    render(
      <ConversationActions {...baseProps} status="CLOSED" assignedToUserId={null} />,
    )
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(/conversation is closed/i)).toBeTruthy()
  })

  it('does not allow a second click while an action is in flight', async () => {
    let resolveAction: (value: any) => void = () => {}
    vi.mocked(onTakeoverConversation).mockReturnValue(
      new Promise((resolve) => {
        resolveAction = resolve
      }) as any,
    )

    render(
      <ConversationActions {...baseProps} status="WAITING_AGENT" assignedToUserId={null} />,
    )

    const button = screen.getByRole('button', { name: /take over/i })
    fireEvent.click(button)
    expect(screen.getByRole('button', { name: /taking over/i })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /taking over/i }))
    expect(onTakeoverConversation).toHaveBeenCalledTimes(1)

    resolveAction({ ok: true, data: {} })
    await waitFor(() => expect(baseProps.onChanged).toHaveBeenCalled())
  })
})

describe('ConversationActions optimistic updates', () => {
  afterEach(() => cleanup())

  it('applies the expected state before the server answers', async () => {
    let finish: (v: any) => void = () => {}
    vi.mocked(onTakeoverConversation).mockReturnValue(new Promise((r) => (finish = r)) as any)
    const onOptimistic = vi.fn()
    const onChanged = vi.fn()
    render(
      <ConversationActions
        conversationId="room-1"
        currentUserId="agent-1"
        role="AGENT"
        status="WAITING_AGENT"
        assignedToUserId={null}
        onChanged={onChanged}
        onOptimistic={onOptimistic}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /take over/i }))
    expect(onOptimistic).toHaveBeenCalledWith({ status: 'LIVE', assignedToUserId: 'agent-1' })
    expect(onChanged).not.toHaveBeenCalled()
    finish({ ok: true, data: {} })
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })

  it('reconciles with the server after a failure so the optimistic state is undone', async () => {
    vi.mocked(onReturnToBot).mockResolvedValue({ ok: false, error: 'NOT_CONVERSATION_OWNER' } as any)
    const onOptimistic = vi.fn()
    const onChanged = vi.fn()
    render(
      <ConversationActions
        conversationId="room-1"
        currentUserId="agent-1"
        role="AGENT"
        status="LIVE"
        assignedToUserId="agent-1"
        onChanged={onChanged}
        onOptimistic={onOptimistic}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /return to bot/i }))
    expect(onOptimistic).toHaveBeenCalledWith({ status: 'BOT', assignedToUserId: null })
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(screen.getByText(/only the assigned agent/i)).toBeTruthy()
  })
})
