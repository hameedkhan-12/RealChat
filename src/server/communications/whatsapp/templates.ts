import 'server-only'
import type { Prisma, WhatsAppTemplateCategory } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { decryptSecret } from '@/lib/secret-box'
import { getEnv } from '@/env'
import { GraphError, graphRequest, type FetchLike } from './graph'

const CATEGORIES = new Set<WhatsAppTemplateCategory>(['MARKETING', 'UTILITY', 'AUTHENTICATION'])
const FIELDS = 'id,name,language,status,category,components,quality_score,rejected_reason,parameter_format'
const MAX_PAGES = 50

type MetaTemplate = {
  id: string
  name: string
  language: string
  status: string
  category: string
  components?: unknown[]
  quality_score?: { score?: string }
  rejected_reason?: string
  parameter_format?: string
}

/**
 * Server-only: a WABA id and a token that can manage it. With an account
 * id, a number of the domain on that account; otherwise the default number.
 */
async function wabaCredentials(domainId: string, businessAccountId?: string) {
  const config = await client.whatsAppConfig.findFirst({
    where: { domainId, ...(businessAccountId ? { businessAccountId } : { businessAccountId: { not: null } }) },
    orderBy: [{ isActive: 'desc' }, { isDefault: 'desc' }, { createdAt: 'asc' }],
    select: { businessAccountId: true, accessTokenCiphertext: true },
  })
  if (!config) {
    const any = await client.whatsAppConfig.count({ where: { domainId } })
    throw new HttpError(409, any ? 'WHATSAPP_BUSINESS_ACCOUNT_MISSING' : 'WHATSAPP_NOT_CONFIGURED')
  }
  const accessToken = decryptSecret(domainId, config.accessTokenCiphertext)
  if (!accessToken) throw new HttpError(409, 'WHATSAPP_NOT_CONFIGURED')
  return {
    businessAccountId: config.businessAccountId!,
    credentials: { accessToken, graphVersion: getEnv().WHATSAPP_GRAPH_VERSION },
  }
}

function toRow(domainId: string, businessAccountId: string, t: MetaTemplate) {
  const category = (t.category?.toUpperCase() ?? 'UTILITY') as WhatsAppTemplateCategory
  return {
    domainId,
    businessAccountId,
    metaTemplateId: String(t.id),
    name: t.name,
    language: t.language,
    category: CATEGORIES.has(category) ? category : 'UTILITY',
    status: (t.status ?? 'PENDING').toUpperCase(),
    parameterFormat: (t.parameter_format ?? 'POSITIONAL').toUpperCase(),
    components: (t.components ?? []) as Prisma.InputJsonValue,
    qualityScore: t.quality_score?.score ?? null,
    rejectedReason: t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null,
    lastSyncedAt: new Date(),
  }
}

function graphFailure(error: unknown): never {
  if (error instanceof GraphError) {
    throw new HttpError(error.status === 401 || error.code === 190 ? 409 : 502, 'WHATSAPP_GRAPH_ERROR', {
      detail: error.message,
    })
  }
  throw error
}

/**
 * Mirrors every template of the domain's WABA. Templates Meta no longer
 * returns are marked DELETED rather than removed, so message history that
 * references them stays readable.
 */
export async function syncWhatsAppTemplates(domainId: string, fetchImpl?: FetchLike, onlyAccountId?: string) {
  const accounts = onlyAccountId
    ? [onlyAccountId]
    : (
        await client.whatsAppConfig.findMany({
          where: { domainId, businessAccountId: { not: null } },
          distinct: ['businessAccountId'],
          select: { businessAccountId: true },
        })
      ).map((c) => c.businessAccountId!)
  if (!accounts.length) await wabaCredentials(domainId) // throws the right error
  let synced = 0
  for (const accountId of accounts) synced += await syncAccountTemplates(domainId, accountId, fetchImpl)
  return { synced, accounts: accounts.length }
}

async function syncAccountTemplates(domainId: string, accountId: string, fetchImpl?: FetchLike) {
  const { businessAccountId, credentials } = await wabaCredentials(domainId, accountId)
  const fetched: MetaTemplate[] = []
  let after: string | undefined
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await graphRequest<{ data?: MetaTemplate[]; paging?: { cursors?: { after?: string }; next?: string } }>(
        credentials,
        `${businessAccountId}/message_templates`,
        { query: { fields: FIELDS, limit: '100', after } },
        fetchImpl
      )
      fetched.push(...(res.data ?? []))
      after = res.paging?.next ? res.paging.cursors?.after : undefined
      if (!after) break
    }
  } catch (error) {
    graphFailure(error)
  }

  const seen = fetched.map((t) => String(t.id))
  await client.$transaction(async (tx) => {
    for (const t of fetched) {
      const row = toRow(domainId, businessAccountId, t)
      await tx.whatsAppTemplate.upsert({
        where: { domainId_metaTemplateId: { domainId, metaTemplateId: row.metaTemplateId } },
        create: row,
        update: row,
      })
    }
    await tx.whatsAppTemplate.updateMany({
      where: { domainId, businessAccountId, metaTemplateId: { notIn: seen }, status: { not: 'DELETED' } },
      data: { status: 'DELETED', lastSyncedAt: new Date() },
    })
  })
  return fetched.length
}

export type CreateTemplateInput = {
  name: string
  language: string
  category: WhatsAppTemplateCategory
  parameterFormat?: 'POSITIONAL' | 'NAMED'
  components: Record<string, unknown>[]
  /** Target account; defaults to the default number's account. */
  businessAccountId?: string
}

/** Submits a template for Meta review and stores it as PENDING. */
export async function createWhatsAppTemplate(domainId: string, input: CreateTemplateInput, fetchImpl?: FetchLike) {
  const { businessAccountId, credentials } = await wabaCredentials(domainId, input.businessAccountId)
  let created: { id: string; status?: string; category?: string }
  try {
    created = await graphRequest(
      credentials,
      `${businessAccountId}/message_templates`,
      {
        method: 'POST',
        body: {
          name: input.name,
          language: input.language,
          category: input.category,
          ...(input.parameterFormat ? { parameter_format: input.parameterFormat.toLowerCase() } : {}),
          components: input.components,
        },
      },
      fetchImpl
    )
  } catch (error) {
    graphFailure(error)
  }
  const row = toRow(domainId, businessAccountId, {
    id: created.id,
    name: input.name,
    language: input.language,
    status: created.status ?? 'PENDING',
    category: created.category ?? input.category,
    components: input.components,
    parameter_format: input.parameterFormat,
  })
  return client.whatsAppTemplate.upsert({
    where: { domainId_metaTemplateId: { domainId, metaTemplateId: row.metaTemplateId } },
    create: row,
    update: row,
  })
}

/** Deletes one template version at Meta, then locally. */
export async function deleteWhatsAppTemplate(domainId: string, templateId: string, fetchImpl?: FetchLike) {
  const template = await client.whatsAppTemplate.findFirst({ where: { id: templateId, domainId } })
  if (!template) throw new HttpError(404, 'TEMPLATE_NOT_FOUND')
  const { businessAccountId, credentials } = await wabaCredentials(domainId, template.businessAccountId)
  try {
    await graphRequest(
      credentials,
      `${businessAccountId}/message_templates`,
      { method: 'DELETE', query: { name: template.name, hsm_id: template.metaTemplateId } },
      fetchImpl
    )
  } catch (error) {
    // Already gone at Meta: still remove it here.
    if (!(error instanceof GraphError && error.status === 404)) graphFailure(error)
  }
  await client.whatsAppTemplate.update({ where: { id: template.id }, data: { status: 'DELETED' } })
}

export type TemplateWebhookChange = {
  field?: string
  value?: {
    event?: string
    message_template_id?: number | string
    reason?: string | null
    new_category?: string
    new_quality_score?: string
    rejection_info?: { reason?: string }
  }
}

/**
 * Applies `message_template_status_update`, `template_category_update` and
 * `message_template_quality_update` webhooks. Keyed by WABA id (the entry
 * id) and Meta template id; unknown templates are picked up by the next sync.
 */
export async function applyTemplateWebhook(businessAccountId: string, change: TemplateWebhookChange): Promise<boolean> {
  const value = change.value
  const metaTemplateId = value?.message_template_id !== undefined ? String(value.message_template_id) : null
  if (!metaTemplateId || !/^\d{1,32}$/.test(businessAccountId)) return false
  let data: Prisma.WhatsAppTemplateUpdateManyMutationInput
  switch (change.field) {
    case 'message_template_status_update': {
      if (!value?.event) return false
      const reason = value.rejection_info?.reason ?? value.reason
      data = {
        status: value.event.toUpperCase(),
        rejectedReason: reason && reason !== 'NONE' ? reason.slice(0, 500) : null,
      }
      break
    }
    case 'template_category_update': {
      const category = value?.new_category?.toUpperCase() as WhatsAppTemplateCategory | undefined
      if (!category || !CATEGORIES.has(category)) return false
      data = { category }
      break
    }
    case 'message_template_quality_update':
      if (!value?.new_quality_score) return false
      data = { qualityScore: value.new_quality_score.toUpperCase().slice(0, 20) }
      break
    default:
      return false
  }
  const updated = await client.whatsAppTemplate.updateMany({
    where: { businessAccountId, metaTemplateId },
    data: { ...data, lastSyncedAt: new Date() },
  })
  if (!updated.count) logger.info('template webhook for unknown template', { field: change.field })
  return updated.count > 0
}
