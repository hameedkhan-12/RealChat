import 'server-only'
import { client } from '@/lib/prisma'

export type SetupStep = {
  key: 'widget' | 'projects' | 'knowledge' | 'team' | 'ai' | 'whatsapp'
  label: string
  hint: string
  /** Path with `{settings}` standing for the website's settings page. */
  href: string
  done: boolean
  optional?: boolean
}

/**
 * The guided setup a new agency sees on its dashboard, for one website. Every
 * check is a cheap indexed count; the card disappears once the required steps
 * are done.
 */
export async function getSetupSteps(domainId: string): Promise<SetupStep[]> {
  // All in parallel: the team counts reach the workspace through the website,
  // so nothing waits for a separate workspace lookup.
  const inWorkspace = { domains: { some: { id: domainId } } }
  const [chats, projects, knowledge, members, invites, bot, whatsapp] = await Promise.all([
    client.chatRoom.count({ where: { domainId, channel: 'WIDGET' } }),
    client.realEstateProject.count({ where: { domainId, status: 'ACTIVE' } }),
    client.knowledgeItem.count({ where: { domainId, isActive: true } }),
    client.workspaceMember.count({ where: { workspace: inWorkspace } }),
    client.domainInvite.count({ where: { domain: { workspace: inWorkspace }, acceptedAt: null } }),
    client.chatBot.findUnique({ where: { domainId }, select: { aiAgentEnabled: true } }),
    client.whatsAppConfig.count({ where: { domainId, isActive: true } }),
  ])
  return [
    { key: 'widget', label: 'Add the chat widget to your website', hint: 'Paste one line of code before </body>.', href: '/embed', done: chats > 0 },
    { key: 'projects', label: 'Add your projects', hint: 'Locations, sizes and prices the assistant can talk about, or import a CSV.', href: '/projects', done: projects > 0 },
    { key: 'knowledge', label: 'Add answers to common questions', hint: 'Payment plans, possession dates, office address.', href: '/knowledge', done: knowledge > 0 },
    { key: 'team', label: 'Invite your sales team', hint: 'They answer chats the assistant hands over.', href: '/team', done: members + invites > 1 },
    { key: 'ai', label: 'Turn on the AI sales agent', hint: 'Try it in the test chat first.', href: '{settings}?tab=ai', done: Boolean(bot?.aiAgentEnabled) },
    { key: 'whatsapp', label: 'Connect WhatsApp', hint: 'Answer WhatsApp leads in the same inbox.', href: '{settings}?tab=notifications', done: whatsapp > 0, optional: true },
  ]
}
