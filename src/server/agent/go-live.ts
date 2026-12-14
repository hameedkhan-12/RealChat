import 'server-only'
import { client } from '@/lib/prisma'
import { getAgentProvider } from '@/server/agent/run'

export type GoLiveCheck = {
  key: string
  label: string
  done: boolean
  /** Needed before turning the agent on for real visitors. */
  required: boolean
  hint: string
}

/** Knowledge items a pilot should have before visitors ask real questions. */
export const RECOMMENDED_KNOWLEDGE_ITEMS = 10

/**
 * What a workspace still needs before the AI agent talks to real visitors.
 * Every check is a cheap count or flag read, scoped to the workspace.
 */
export async function goLiveChecks(domainId: string): Promise<GoLiveCheck[]> {
  const [domain, bot, projects, knowledge, rules, widgetChats, previews, whatsapp] = await Promise.all([
    client.domain.findUniqueOrThrow({
      where: { id: domainId },
      select: { allowedOrigins: true, notificationEmails: true, availabilityConfigured: true },
    }),
    client.chatBot.findUnique({ where: { domainId }, select: { aiAgentEnabled: true } }),
    client.realEstateProject.count({ where: { domainId, status: 'ACTIVE', isPublic: true } }),
    client.knowledgeItem.count({ where: { domainId, isActive: true } }),
    client.availabilityRule.count({ where: { domainId } }),
    client.chatRoom.count({ where: { domainId, channel: 'WIDGET' } }),
    client.aiUsageEvent.count({ where: { domainId, outcome: 'preview' } }),
    client.whatsAppConfig.count({ where: { domainId, isActive: true } }),
  ])

  return [
    {
      key: 'provider',
      label: 'AI provider connected',
      done: Boolean(getAgentProvider()),
      required: true,
      hint: 'Set ANTHROPIC_API_KEY on the server and redeploy.',
    },
    {
      key: 'projects',
      label: 'Projects added',
      done: projects > 0,
      required: true,
      hint: 'Add your active projects with city, location and starting price (Projects page, or import a CSV).',
    },
    {
      key: 'knowledge',
      label: `Knowledge: ${knowledge} of ${RECOMMENDED_KNOWLEDGE_ITEMS}+ FAQs`,
      done: knowledge >= RECOMMENDED_KNOWLEDGE_ITEMS,
      required: knowledge === 0,
      hint: 'Add payment plans, prices, locations, possession dates and office details (Knowledge page, or import a CSV).',
    },
    {
      key: 'hours',
      label: 'Working hours set',
      done: domain.availabilityConfigured || rules > 0,
      required: false,
      hint: 'Set them under Availability. The agent offers visit times and says when the team is back.',
    },
    {
      key: 'notifications',
      label: 'Team gets lead and handoff emails',
      done: domain.notificationEmails.length > 0,
      required: false,
      hint: 'Add your sales team’s email under Notifications, so handoffs are picked up.',
    },
    {
      key: 'tested',
      label: 'Tried the test chat',
      done: previews > 0,
      required: false,
      hint: 'Ask the test chat the questions your visitors ask, in Urdu and Roman Urdu too.',
    },
    {
      key: 'widget',
      label: 'Chat widget on your website',
      done: widgetChats > 0 || domain.allowedOrigins.length > 0,
      required: false,
      hint: 'Copy the embed code from Domain Settings into your website.',
    },
    {
      key: 'enabled',
      label: 'AI sales agent turned on',
      done: Boolean(bot?.aiAgentEnabled),
      required: true,
      hint: 'Turn it on below when the checks above are done.',
    },
    {
      key: 'whatsapp',
      label: 'WhatsApp number connected (optional)',
      done: whatsapp > 0,
      required: false,
      hint: 'Connect a number under Communication settings to answer WhatsApp too.',
    },
  ]
}
