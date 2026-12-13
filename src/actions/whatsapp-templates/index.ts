'use server'

import { z } from 'zod'
import { client } from '@/lib/prisma'
import { action } from '@/lib/action'
import { requireDomainAccess } from '@/lib/auth'
import { HttpError } from '@/lib/errors'
import { templateNeeds } from '@/lib/whatsapp/templates'
import {
  createWhatsAppTemplate,
  deleteWhatsAppTemplate,
  syncWhatsAppTemplates,
} from '@/server/communications/whatsapp/templates'

const DomainId = z.string().uuid()

/** Templates for the composer and settings. Agents see approved ones only. */
export const onListWhatsAppTemplates = async (domainId: string, options: { includeAll?: boolean } = {}) => {
  return action(async () => {
    const { membership } = await requireDomainAccess(DomainId.parse(domainId), 'AGENT')
    const all = options.includeAll && membership.role === 'OWNER'
    const templates = await client.whatsAppTemplate.findMany({
      where: { domainId, ...(all ? { status: { not: 'DELETED' } } : { status: 'APPROVED' }) },
      orderBy: [{ name: 'asc' }, { language: 'asc' }],
      select: {
        id: true,
        name: true,
        language: true,
        category: true,
        status: true,
        parameterFormat: true,
        components: true,
        qualityScore: true,
        rejectedReason: true,
        lastSyncedAt: true,
      },
    })
    return templates.map((t) => ({ ...t, needs: templateNeeds(t) }))
  })
}

/** OWNER: pull every template from Meta. */
export const onSyncWhatsAppTemplates = async (domainId: string) => {
  return action(async () => {
    await requireDomainAccess(DomainId.parse(domainId), 'OWNER')
    return syncWhatsAppTemplates(domainId)
  })
}

const Component = z.record(z.string(), z.unknown())
const CreateTemplate = z.object({
  // Meta: lowercase letters, digits and underscores, up to 512 chars.
  name: z.string().trim().regex(/^[a-z0-9_]{1,512}$/),
  language: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/),
  category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION']),
  parameterFormat: z.enum(['POSITIONAL', 'NAMED']).optional(),
  components: z.array(Component).min(1).max(10),
})

/** OWNER: submit a new template for Meta's review. */
export const onCreateWhatsAppTemplate = async (domainId: string, input: z.input<typeof CreateTemplate>) => {
  return action(async () => {
    await requireDomainAccess(DomainId.parse(domainId), 'OWNER')
    const parsed = CreateTemplate.safeParse(input)
    if (!parsed.success) throw new HttpError(400, 'INVALID_TEMPLATE')
    const created = await createWhatsAppTemplate(domainId, parsed.data)
    return { id: created.id, status: created.status }
  })
}

/** OWNER: delete a template at Meta and mark it deleted here. */
export const onDeleteWhatsAppTemplate = async (domainId: string, templateId: string) => {
  return action(async () => {
    await requireDomainAccess(DomainId.parse(domainId), 'OWNER')
    await deleteWhatsAppTemplate(domainId, z.string().uuid().parse(templateId))
    return { deleted: true }
  })
}
