import 'server-only'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { getEnv } from '@/env'
import { whatsappTemplateFor, type CommunicationChannel, type CommunicationEventType } from '@/lib/communications'
import type { DeliveryMetadata, RenderedNotification } from './communication.types'
import { buildLeadCreatedEmail, buildLeadCreatedWhatsAppParameters } from './templates/lead-created'
import { buildLeadAssignedEmail, buildLeadAssignedWhatsAppParameters } from './templates/lead-assigned'
import {
  buildFollowUpReminderEmail,
  buildFollowUpWhatsAppParameters,
} from './templates/follow-up-reminder'
import {
  buildVisitorConfirmationEmail,
  buildVisitorConfirmationWhatsAppParameters,
} from './templates/visitor-confirmation'
import { buildHandoffEmail } from './templates/handoff'
import type { CompanyContext, LeadEmailContext } from './templates/types'

type DeliverySource = {
  domainId: string
  channel: CommunicationChannel
  eventType: CommunicationEventType
  leadId: string | null
  roomId: string | null
  metadata: Prisma.JsonValue | null
}

function metadataOf(value: Prisma.JsonValue | null): DeliveryMetadata {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as DeliveryMetadata
}

function contactLabel(email: string | null, phone: string | null): string | null {
  return email?.trim() || phone?.trim() || null
}

/**
 * Renders a delivery from live tenant-scoped data at send time. No message body
 * is stored in the delivery row, so notes edited after enqueueing never leak
 * into an email and the database keeps no unnecessary copies of content.
 *
 * Returns null when the referenced business record no longer exists. The worker
 * records a permanent failure instead of sending a stale message.
 */
export async function renderNotification(
  delivery: DeliverySource
): Promise<RenderedNotification | null> {
  const env = getEnv()
  const domain = await client.domain.findFirst({
    where: { id: delivery.domainId },
    select: { id: true, name: true, timezone: true },
  })
  if (!domain) return null

  const company: CompanyContext = {
    name: domain.name,
    timezone: domain.timezone || 'UTC',
    dashboardBaseUrl: env.NEXT_PUBLIC_APP_URL,
  }
  const metadata = metadataOf(delivery.metadata)

  async function leadContext(): Promise<LeadEmailContext | null> {
    if (!delivery.leadId) return null
    const lead = await client.lead.findFirst({
      where: { id: delivery.leadId, domainId: delivery.domainId },
      select: {
        id: true,
        createdAt: true,
        customer: { select: { name: true, email: true, phone: true } },
        project: { select: { name: true } },
        room: {
          select: {
            qualification: {
              select: { propertyType: true, purpose: true, timeline: true, budget: true },
            },
          },
        },
      },
    })
    if (!lead) return null
    const qualification = (lead as any).room?.qualification
    const requirements = [
      qualification?.propertyType && `Property: ${qualification.propertyType}`,
      qualification?.purpose && `Purpose: ${qualification.purpose}`,
      qualification?.timeline && `Timeline: ${qualification.timeline}`,
    ].filter(Boolean) as string[]
    return {
      company,
      leadId: lead.id,
      customer: {
        name: lead.customer.name,
        email: lead.customer.email,
        phone: lead.customer.phone,
      },
      projectName: lead.project?.name ?? null,
      budget: qualification?.budget ?? null,
      requirements,
      capturedAt: lead.createdAt,
    }
  }

  const lead = await leadContext()

  if (delivery.channel === 'EMAIL' && delivery.eventType === 'LEAD_CREATED' && lead) {
    return {
      channel: 'EMAIL',
      content: buildLeadCreatedEmail(lead),
    }
  }
  if (delivery.channel === 'EMAIL' && delivery.eventType === 'LEAD_ASSIGNED' && lead) {
    const assignedBy = metadata.assignedByUserId
      ? await client.user.findFirst({
          where: { id: metadata.assignedByUserId },
          select: { fullname: true },
        })
      : null
    const context = {
      company,
      leadId: lead.leadId,
      customerName: lead.customer.name,
      projectName: lead.projectName,
      budget: lead.budget,
      assignedByName: assignedBy?.fullname ?? null,
    }
    return { channel: 'EMAIL', content: buildLeadAssignedEmail(context) }
  }
  if (delivery.channel === 'EMAIL' && delivery.eventType === 'FOLLOW_UP_REMINDER' && metadata.followUpId) {
    const followUp = await client.leadFollowUp.findFirst({
      where: { id: metadata.followUpId, domainId: delivery.domainId },
      select: {
        id: true,
        title: true,
        description: true,
        dueAt: true,
        status: true,
        lead: {
          select: {
            id: true,
            customer: { select: { name: true } },
            project: { select: { name: true } },
          },
        },
      },
    })
    if (!followUp || followUp.status !== 'PENDING') return null
    const context = {
      company,
      leadId: followUp.lead.id,
      title: followUp.title,
      description: followUp.description,
      customerName: followUp.lead.customer.name,
      projectName: followUp.lead.project?.name ?? null,
      dueAt: followUp.dueAt,
    }
    return { channel: 'EMAIL', content: buildFollowUpReminderEmail(context) }
  }
  if (delivery.channel === 'EMAIL' && delivery.eventType === 'VISITOR_CONFIRMATION' && lead) {
    return {
      channel: 'EMAIL',
      content: buildVisitorConfirmationEmail({
        company,
        customerName: lead.customer.name,
        projectName: lead.projectName,
      }),
    }
  }
  if (delivery.channel === 'EMAIL' && delivery.eventType === 'HANDOFF_REQUESTED' && delivery.roomId) {
    const room = await client.chatRoom.findFirst({
      where: { id: delivery.roomId, domainId: delivery.domainId },
      select: {
        id: true,
        handoffRequestedAt: true,
        createdAt: true,
        customer: { select: { name: true, email: true, phone: true } },
      },
    })
    if (!room) return null
    return {
      channel: 'EMAIL',
      content: buildHandoffEmail({
        companyName: company.name,
        timezone: company.timezone,
        customerName: room.customer.name,
        customerContact: contactLabel(room.customer.email, room.customer.phone),
        requestedAt: room.handoffRequestedAt ?? room.createdAt,
        dashboardUrl: `${company.dashboardBaseUrl.replace(/\/$/, '')}/conversations/${room.id}`,
      }),
    }
  }

  // WhatsApp variants share the same live context. Handoff alerts are email
  // only: no extra WhatsApp template is required for the first release.
  if (delivery.channel !== 'WHATSAPP' || delivery.eventType === 'HANDOFF_REQUESTED') return null
  const template = whatsappTemplateFor(delivery.eventType)
  if (!template || !lead) return null

  let parameters: string[]
  if (delivery.eventType === 'LEAD_CREATED') {
    parameters = buildLeadCreatedWhatsAppParameters(lead)
  } else if (delivery.eventType === 'LEAD_ASSIGNED') {
    const assignedBy = metadata.assignedByUserId
      ? await client.user.findFirst({
          where: { id: metadata.assignedByUserId },
          select: { fullname: true },
        })
      : null
    parameters = buildLeadAssignedWhatsAppParameters({
      company,
      leadId: lead.leadId,
      customerName: lead.customer.name,
      projectName: lead.projectName,
      budget: lead.budget,
      assignedByName: assignedBy?.fullname ?? null,
    })
  } else if (delivery.eventType === 'FOLLOW_UP_REMINDER' && metadata.followUpId) {
    const followUp = await client.leadFollowUp.findFirst({
      where: { id: metadata.followUpId, domainId: delivery.domainId },
      select: {
        title: true,
        dueAt: true,
        status: true,
        lead: { select: { customer: { select: { name: true } } } },
      },
    })
    if (!followUp || followUp.status !== 'PENDING') return null
    parameters = buildFollowUpWhatsAppParameters({
      company,
      leadId: lead.leadId,
      title: followUp.title,
      description: null,
      customerName: followUp.lead.customer.name,
      projectName: lead.projectName,
      dueAt: followUp.dueAt,
    })
  } else if (delivery.eventType === 'VISITOR_CONFIRMATION') {
    parameters = buildVisitorConfirmationWhatsAppParameters({
      company,
      customerName: lead.customer.name,
      projectName: lead.projectName,
    })
  } else {
    return null
  }

  return {
    channel: 'WHATSAPP',
    content: {
      templateName: template.name,
      languageCode: 'en',
      parameters: parameters.slice(0, template.parameters),
    },
  }
}

