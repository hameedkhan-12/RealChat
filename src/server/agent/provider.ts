import type { AgentTool } from '@/server/agent/tools'

/**
 * The seam between the agent loop and an LLM vendor. A provider owns its own
 * wire format (including anything that must be echoed back unchanged, such
 * as thinking blocks), so the loop only sees text, tool calls and usage.
 * Claude is the shipped provider; a bring-your-own-key provider can be added
 * by implementing this interface.
 */

export type TranscriptTurn = { role: 'user' | 'assistant'; text: string }

export type ToolCall = { id: string; name: string; input: unknown }

export type ToolResultInput = { id: string; content: string; isError: boolean }

export type TokenUsage = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export type ModelTurn = {
  /** end: final reply; tool_use: run toolCalls and continue; others stop the loop. */
  stop: 'end' | 'tool_use' | 'refusal' | 'max_tokens' | 'other'
  text: string
  toolCalls: ToolCall[]
  usage: TokenUsage
  /** The model that actually served the turn (can differ after a fallback). */
  model: string
}

export type AgentSessionInput = {
  /** Stable instructions shared by every conversation (cached by providers that can). */
  system: string
  /** Per-workspace context: company, projects, date. */
  context: string
  transcript: TranscriptTurn[]
  tools: readonly AgentTool[]
}

export interface AgentSession {
  /** First call: no results. Later calls: one result per tool call of the previous turn. */
  next(toolResults?: ToolResultInput[]): Promise<ModelTurn>
}

export interface AgentProvider {
  readonly name: string
  readonly model: string
  start(input: AgentSessionInput): AgentSession
}

export const emptyUsage = (): TokenUsage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  }
}
