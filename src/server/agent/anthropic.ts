import 'server-only'
import Anthropic from '@anthropic-ai/sdk'
import type { BetaContentBlockParam, BetaMessageParam, BetaToolUnion } from '@anthropic-ai/sdk/resources/beta/messages/messages'
import type {
  AgentProvider,
  AgentSession,
  AgentSessionInput,
  ModelTurn,
  ToolResultInput,
  TranscriptTurn,
} from '@/server/agent/provider'

export type AnthropicProviderOptions = {
  apiKey: string
  model: string
  effort: 'low' | 'medium' | 'high'
  maxTokens?: number
  /** Injected in tests. */
  client?: Pick<Anthropic, 'beta'>
}

/** Messages must start with the visitor and alternate roles. */
export function toMessages(transcript: TranscriptTurn[]): BetaMessageParam[] {
  const out: BetaMessageParam[] = []
  for (const turn of transcript) {
    const text = turn.text.trim()
    if (!text) continue
    const last = out[out.length - 1]
    if (last && last.role === turn.role) {
      last.content = `${last.content as string}\n\n${text}`
    } else {
      out.push({ role: turn.role, content: text })
    }
  }
  if (out[0]?.role === 'assistant') out.unshift({ role: 'user', content: '(The visitor opened the chat.)' })
  return out
}

const STOP: Record<string, ModelTurn['stop']> = {
  end_turn: 'end',
  stop_sequence: 'end',
  tool_use: 'tool_use',
  refusal: 'refusal',
  max_tokens: 'max_tokens',
}

/**
 * Claude through Anthropic's SDK: adaptive thinking, strict tool schemas,
 * prompt caching (tools + instructions as a stable prefix, then the growing
 * conversation) and the server-side refusal fallback.
 */
export class AnthropicProvider implements AgentProvider {
  readonly name = 'anthropic'
  readonly model: string
  private readonly client: Pick<Anthropic, 'beta'>

  constructor(private readonly options: AnthropicProviderOptions) {
    this.model = options.model
    this.client = options.client ?? new Anthropic({ apiKey: options.apiKey, timeout: 45_000, maxRetries: 2 })
  }

  start(input: AgentSessionInput): AgentSession {
    const tools: BetaToolUnion[] = input.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema,
      strict: true,
    }))
    const messages = toMessages(input.transcript)
    const { client, model, options } = this

    return {
      async next(toolResults?: ToolResultInput[]): Promise<ModelTurn> {
        if (toolResults?.length) {
          messages.push({
            role: 'user',
            content: toolResults.map((r) => ({
              type: 'tool_result' as const,
              tool_use_id: r.id,
              content: r.content,
              is_error: r.isError,
            })),
          })
        }

        const response = await client.beta.messages.create({
          model,
          max_tokens: options.maxTokens ?? 4096,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          thinking: { type: 'adaptive' },
          output_config: { effort: options.effort },
          // Automatic breakpoint on the conversation, plus one on the stable
          // instructions so every workspace shares the tools+system prefix.
          cache_control: { type: 'ephemeral' },
          system: [
            { type: 'text', text: input.system, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: input.context },
          ],
          tools,
          messages,
        })

        // Echo the whole assistant turn back (thinking and fallback blocks
        // included) so the next request continues the same conversation.
        messages.push({ role: 'assistant', content: response.content as BetaContentBlockParam[] })

        const text = response.content
          .flatMap((b) => (b.type === 'text' ? [b.text] : []))
          .join('\n')
          .trim()
        const toolCalls = response.content.flatMap((b) =>
          b.type === 'tool_use' ? [{ id: b.id, name: b.name, input: b.input }] : []
        )
        const u = response.usage
        return {
          stop: STOP[response.stop_reason ?? ''] ?? 'other',
          text,
          toolCalls,
          model: response.model,
          usage: {
            inputTokens: u.input_tokens,
            outputTokens: u.output_tokens,
            cacheReadTokens: u.cache_read_input_tokens ?? 0,
            cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
          },
        }
      },
    }
  }
}
