'use server'

import { z } from 'zod'
import { client } from '@/lib/prisma'
import { requireDomainAccess } from '@/lib/auth'
import { action } from '@/lib/action'
import { assertFeature, workspaceIdOf } from '@/server/billing'
import { getAgentProvider, monthStart, previewSalesAgent, type AgentPreviewResult } from '@/server/agent/run'
import { rateLimit } from '@/lib/rate-limit'
import { goLiveChecks, type GoLiveCheck } from '@/server/agent/go-live'
import { HttpError } from '@/lib/errors'

const DomainId = z.string().uuid()

const AiAgentSettingsSchema = z.object({
  enabled: z.boolean(),
  monthlyReplyLimit: z.number().int().min(0).max(1_000_000),
  instructions: z.string().trim().max(2000).nullable(),
})
export type AiAgentSettingsInput = z.infer<typeof AiAgentSettingsSchema>

export type AiAgentOverview = AiAgentSettingsInput & {
  /** A provider key is set on the server. */
  configured: boolean
  model: string | null
  checks: GoLiveCheck[]
  usage: { replies: number; handoffs: number; failures: number; inputTokens: number; outputTokens: number; cacheReadTokens: number }
}

/** Members: the AI agent's settings and this month's usage. */
export const onGetAiAgentSettings = async (domainId: string) =>
  action(async (): Promise<AiAgentOverview> => {
    const id = DomainId.parse(domainId)
    await requireDomainAccess(id, 'AGENT')
    const since = monthStart(new Date())
    const [bot, byOutcome, tokens, checks] = await Promise.all([
      client.chatBot.findUnique({
        where: { domainId: id },
        select: { aiAgentEnabled: true, aiAgentMonthlyReplyLimit: true, aiAgentInstructions: true },
      }),
      client.aiUsageEvent.groupBy({
        by: ['outcome'],
        where: { domainId: id, createdAt: { gte: since } },
        _count: { _all: true },
      }),
      client.aiUsageEvent.aggregate({
        where: { domainId: id, createdAt: { gte: since } },
        _sum: { inputTokens: true, outputTokens: true, cacheReadTokens: true },
      }),
      goLiveChecks(id),
    ])
    const count = (o: string) => byOutcome.find((g) => g.outcome === o)?._count._all ?? 0
    const provider = getAgentProvider()
    return {
      enabled: bot?.aiAgentEnabled ?? false,
      monthlyReplyLimit: bot?.aiAgentMonthlyReplyLimit ?? 1000,
      instructions: bot?.aiAgentInstructions ?? null,
      configured: Boolean(provider),
      model: provider?.model ?? null,
      checks,
      usage: {
        replies: count('replied'),
        handoffs: count('handoff'),
        failures: count('error') + count('refusal'),
        inputTokens: tokens._sum.inputTokens ?? 0,
        outputTokens: tokens._sum.outputTokens ?? 0,
        cacheReadTokens: tokens._sum.cacheReadTokens ?? 0,
      },
    }
  })

/** OWNER: turn the agent on or off, set its monthly limit and instructions. */
export const onUpdateAiAgentSettings = async (domainId: string, input: AiAgentSettingsInput) =>
  action(async () => {
    const id = DomainId.parse(domainId)
    await requireDomainAccess(id, 'OWNER')
    const data = AiAgentSettingsSchema.parse(input)
    if (data.enabled) await assertFeature(await workspaceIdOf(id), 'aiAgent')
    const values = {
      aiAgentEnabled: data.enabled,
      aiAgentMonthlyReplyLimit: data.monthlyReplyLimit,
      aiAgentInstructions: data.instructions || null,
    }
    await client.chatBot.upsert({ where: { domainId: id }, create: { domainId: id, ...values }, update: values })
    return { saved: true }
  })

const PreviewSchema = z.object({
  channel: z.enum(['WIDGET', 'WHATSAPP']).default('WIDGET'),
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().trim().min(1).max(2000) }))
    .min(1)
    .max(40)
    .refine((m) => m[m.length - 1].role === 'user', 'LAST_MESSAGE_MUST_BE_VISITOR'),
  /** Unsaved instructions to try; omit to use the saved ones. */
  instructions: z.string().trim().max(2000).nullable().optional(),
})
export type AiAgentPreviewInput = z.input<typeof PreviewSchema>

/**
 * OWNER: the test chat. Same prompt, tools and knowledge as live chats, but
 * nothing is saved, booked or handed off, and it works with the agent off.
 */
export const onPreviewAiAgent = async (domainId: string, input: AiAgentPreviewInput) =>
  action(async (): Promise<AgentPreviewResult> => {
    const id = DomainId.parse(domainId)
    await requireDomainAccess(id, 'OWNER')
    const data = PreviewSchema.parse(input)
    // Each test message is a paid model call.
    const rl = await rateLimit(`ai-preview:${id}`, 20, 60)
    if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')
    return previewSalesAgent({
      domainId: id,
      channel: data.channel,
      transcript: data.messages,
      instructions: data.instructions,
    })
  })
