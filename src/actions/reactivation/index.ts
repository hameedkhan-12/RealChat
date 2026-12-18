'use server'

import { z } from 'zod'
import { action } from '@/lib/action'
import { requireDomainAccess } from '@/lib/auth'
import {
  addQuietLeads,
  createCampaign,
  getCampaignDetail,
  importOldLeads,
  listCampaigns,
  pauseCampaign,
  setTargetOutcome,
  startCampaign,
  updateCampaignSettings,
} from '@/server/reactivation'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'

/** Re-contacting old leads is bulk outreach in the company's name: owners only. */
const owner = (domainId: string) => requireDomainAccess(domainId, 'OWNER')

async function domainOfCampaign(campaignId: string): Promise<string> {
  const c = await client.reactivationCampaign.findUnique({ where: { id: campaignId }, select: { domainId: true } })
  if (!c) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND')
  return c.domainId
}

const Id = z.string().uuid()

export const onListReactivationCampaigns = async (domainId: string) =>
  action(async () => {
    await owner(domainId)
    return listCampaigns(domainId)
  })

export const onCreateReactivationCampaign = async (domainId: string, name: string) =>
  action(async () => {
    const access = await owner(domainId)
    return createCampaign({ domainId, userId: access.user.id, name: z.string().trim().min(2).max(80).parse(name) })
  })

const TargetStatus = z.enum(['QUEUED', 'SENT', 'REPLIED', 'INTERESTED', 'NOT_INTERESTED', 'OPTED_OUT', 'SKIPPED', 'FAILED'])

export const onGetReactivationCampaign = async (campaignId: string, filter?: string) =>
  action(async () => {
    const domainId = await domainOfCampaign(Id.parse(campaignId))
    await owner(domainId)
    return getCampaignDetail(domainId, campaignId, filter ? TargetStatus.parse(filter) : undefined)
  })

export const onImportOldLeads = async (campaignId: string, csv: string) =>
  action(async () => {
    const domainId = await domainOfCampaign(Id.parse(campaignId))
    const access = await owner(domainId)
    return importOldLeads({ domainId, campaignId, userId: access.user.id, csv: z.string().max(2_000_000).parse(csv) })
  })

export const onAddQuietLeads = async (campaignId: string, quietDays: number) =>
  action(async () => {
    const domainId = await domainOfCampaign(Id.parse(campaignId))
    await owner(domainId)
    return addQuietLeads({ domainId, campaignId, quietDays: z.number().int().min(30).max(3650).parse(quietDays) })
  })

const Settings = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  templateId: z.string().uuid().nullable(),
  variables: z.record(
    z.string().regex(/^[A-Za-z0-9_]{1,60}$/),
    z.union([z.enum(['first_name', 'full_name', 'company', 'project']), z.string().regex(/^text:[\s\S]{1,200}$/)])
  ),
  dailyLimit: z.number().int().min(1).max(1000),
})

export const onUpdateReactivationSettings = async (campaignId: string, input: z.input<typeof Settings>) =>
  action(async () => {
    const domainId = await domainOfCampaign(Id.parse(campaignId))
    await owner(domainId)
    await updateCampaignSettings({ domainId, campaignId, ...Settings.parse(input) })
    return { ok: true }
  })

export const onStartReactivation = async (campaignId: string) =>
  action(async () => {
    const domainId = await domainOfCampaign(Id.parse(campaignId))
    await owner(domainId)
    await startCampaign(domainId, campaignId)
    return { status: 'RUNNING' as const }
  })

export const onPauseReactivation = async (campaignId: string) =>
  action(async () => {
    const domainId = await domainOfCampaign(Id.parse(campaignId))
    await owner(domainId)
    await pauseCampaign(domainId, campaignId)
    return { status: 'PAUSED' as const }
  })

export const onSetReactivationOutcome = async (targetId: string, outcome: 'INTERESTED' | 'NOT_INTERESTED') =>
  action(async () => {
    const t = await client.reactivationTarget.findUnique({ where: { id: Id.parse(targetId) }, select: { domainId: true } })
    if (!t) throw new HttpError(404, 'TARGET_NOT_FOUND')
    await requireDomainAccess(t.domainId)
    await setTargetOutcome({ domainId: t.domainId, targetId, outcome: z.enum(['INTERESTED', 'NOT_INTERESTED']).parse(outcome) })
    return { status: outcome }
  })
