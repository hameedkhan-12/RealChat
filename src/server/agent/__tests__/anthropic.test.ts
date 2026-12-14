import { describe, it, expect, vi } from 'vitest'
import { AnthropicProvider, toMessages } from '@/server/agent/anthropic'
import type { AgentTool } from '@/server/agent/tools'

const tool = {
  name: 'list_projects',
  description: 'List projects',
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
} as unknown as AgentTool

function fakeClient(responses: unknown[]) {
  const create = vi.fn(async () => responses.shift())
  return { create, client: { beta: { messages: { create } } } as never }
}

describe('toMessages', () => {
  it('starts with the visitor, merges same-role turns and drops blanks', () => {
    expect(
      toMessages([
        { role: 'assistant', text: 'Welcome' },
        { role: 'user', text: 'Hi' },
        { role: 'user', text: 'Plots in DHA?' },
        { role: 'assistant', text: '  ' },
      ])
    ).toEqual([
      { role: 'user', content: '(The visitor opened the chat.)' },
      { role: 'assistant', content: 'Welcome' },
      { role: 'user', content: 'Hi\n\nPlots in DHA?' },
    ])
  })
})

describe('AnthropicProvider', () => {
  it('sends strict tools, adaptive thinking, caching and fallbacks, and echoes the turn back', async () => {
    const thinking = { type: 'thinking', thinking: '', signature: 'sig' }
    const { create, client } = fakeClient([
      {
        content: [thinking, { type: 'tool_use', id: 'tu1', name: 'list_projects', input: {} }],
        stop_reason: 'tool_use',
        model: 'claude-opus-5-5',
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: null },
      },
      {
        content: [{ type: 'text', text: 'Here are our projects.' }],
        stop_reason: 'end_turn',
        model: 'claude-opus-5-5',
        usage: { input_tokens: 12, output_tokens: 6, cache_read_input_tokens: 0, cache_creation_input_tokens: 3 },
      },
    ])
    const provider = new AnthropicProvider({ apiKey: 'k', model: 'claude-opus-5-5', effort: 'medium', client })
    const session = provider.start({ system: 'SYSTEM', context: 'CONTEXT', transcript: [{ role: 'user', text: 'Projects?' }], tools: [tool] })

    const first = await session.next()
    expect(first).toMatchObject({ stop: 'tool_use', toolCalls: [{ id: 'tu1', name: 'list_projects', input: {} }] })
    expect(first.usage).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 7, cacheWriteTokens: 0 })

    const req = (create.mock.calls[0] as unknown[])[0] as Record<string, any>
    expect(req).toMatchObject({
      model: 'claude-opus-5-5',
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      cache_control: { type: 'ephemeral' },
    })
    expect(req.tool_choice).toBeUndefined()
    expect(req.tools[0]).toMatchObject({ name: 'list_projects', strict: true })
    expect(req.system[0]).toEqual({ type: 'text', text: 'SYSTEM', cache_control: { type: 'ephemeral' } })
    expect(req.system[1]).toEqual({ type: 'text', text: 'CONTEXT' })

    const second = await session.next([{ id: 'tu1', content: '{"projects":[]}', isError: false }])
    expect(second).toMatchObject({ stop: 'end', text: 'Here are our projects.' })
    const msgs = ((create.mock.calls[1] as unknown[])[0] as Record<string, any>).messages
    // The thinking block goes back unchanged, then the tool result.
    expect(msgs[1]).toEqual({ role: 'assistant', content: [thinking, { type: 'tool_use', id: 'tu1', name: 'list_projects', input: {} }] })
    expect(msgs[2]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu1', content: '{"projects":[]}', is_error: false }],
    })
  })

  it('maps refusals and unknown stops', async () => {
    const { client } = fakeClient([
      { content: [], stop_reason: 'refusal', model: 'm', usage: { input_tokens: 1, output_tokens: 0 } },
    ])
    const session = new AnthropicProvider({ apiKey: 'k', model: 'm', effort: 'low', client }).start({
      system: 's',
      context: 'c',
      transcript: [{ role: 'user', text: 'x' }],
      tools: [],
    })
    await expect(session.next()).resolves.toMatchObject({ stop: 'refusal', text: '' })
  })
})
