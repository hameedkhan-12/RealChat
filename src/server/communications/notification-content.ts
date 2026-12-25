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
import {
  buildDailyDigestEmail,
  buildLeadNurtureEmail,
  buildLeadNurtureWhatsAppParameters,
  buildUnitMatchEmail,
  buildUnitMatchWhatsAppParameters,
  buildVisitFollowUpEmail,
  buildVisitFollowUpWhatsAppParameters,
  buildVisitReminderEmail,
  buildVisitReminderWhatsAppParameters,
} from './templates/follow-ups'
import { buildDigestData } from '@/server/follow-ups/digest'
import { buildWeeklyReportEmail } from './templates/weekly-report'
import { weeklyReportFor } from '@/server/reports/weekly'
import { visitWhen } from '@/lib/overseas'
import { unitTitle } from '@/lib/units'
import { priceLabel } from '@/lib/unit-match'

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

  const whatsapp = (eventType: CommunicationEventType, parameters: string[]): RenderedNotification | null => {
    const template = whatsappTemplateFor(eventType)
    return template
      ? { channel: 'WHATSAPP', content: { templateName: template.name, languageCode: 'en', parameters: parameters.slice(0, template.parameters) } }
      : null
  }

  // Customer follow-ups, visit messages and the team's daily summary.
  if (delivery.eventType === 'LEAD_NURTURE') {
    if (!lead) return null
    const base = { companyName: company.name, customerName: lead.customer.name, projectName: lead.projectName }
    return delivery.channel === 'EMAIL'
      ? { channel: 'EMAIL', content: buildLeadNurtureEmail({ ...base, step: metadata.step ?? 1 }) }
      : whatsapp('LEAD_NURTURE', buildLeadNurtureWhatsAppParameters(base))
  }
  if (delivery.eventType === 'UNIT_MATCH') {
    if (!lead || !metadata.unitMatchId) return null
    const match = await client.unitMatch.findFirst({
      where: { id: metadata.unitMatchId, domainId: delivery.domainId },
      select: {
        reason: true,
        unit: {
          select: {
            code: true, kind: true, bedrooms: true, block: true, floor: true, size: true, price: true, status: true, heldUntil: true,
            project: { select: { name: true, currency: true } },
          },
        },
      },
    })
    // Sold or held since the team pressed send: say nothing rather than offer a unit that's gone.
    const unit = match?.unit
    const free = unit && (unit.status === 'AVAILABLE' || (unit.status === 'ON_HOLD' && unit.heldUntil && unit.heldUntil <= new Date()))
    if (!match || !unit || !free) return null
    const ctx = {
      companyName: company.name,
      customerName: lead.customer.name,
      unit: unitTitle(unit),
      project: unit.project.name,
      price: priceLabel(Number(unit.price), unit.project.currency),
    }
    return delivery.channel === 'EMAIL'
      ? { channel: 'EMAIL', content: buildUnitMatchEmail({ ...ctx, size: unit.size, reason: match.reason }) }
      : whatsapp('UNIT_MATCH', buildUnitMatchWhatsAppParameters(ctx))
  }
  if (delivery.eventType === 'VISIT_REMINDER' || delivery.eventType === 'VISIT_FOLLOW_UP') {
    if (!metadata.bookingId) return null
    const booking = await client.booking.findFirst({
      where: { id: metadata.bookingId, domainId: delivery.domainId },
      select: { status: true, name: true, startsAt: true, visitorTimezone: true, mode: true, meetingUrl: true },
    })
    // A visit cancelled after the message was queued gets nothing. The after-visit
    // message still goes once staff have marked the visit visited or a no-show.
    if (!booking || booking.status === 'CANCELLED') return null
    if (delivery.eventType === 'VISIT_REMINDER' && booking.status !== 'CONFIRMED') return null
    const base = { companyName: company.name, customerName: booking.name }
    if (delivery.eventType === 'VISIT_FOLLOW_UP') {
      return delivery.channel === 'EMAIL'
        ? { channel: 'EMAIL', content: buildVisitFollowUpEmail(base) }
        : whatsapp('VISIT_FOLLOW_UP', buildVisitFollowUpWhatsAppParameters(base))
    }
    // On the buyer's own clock when they booked from another zone.
    const when = visitWhen(booking.startsAt, company.timezone, booking.visitorTimezone)
    const video = booking.mode === 'VIDEO' ? { url: booking.meetingUrl } : null
    return delivery.channel === 'EMAIL'
      ? { channel: 'EMAIL', content: buildVisitReminderEmail({ ...base, when, video, reminder: metadata.reminder ?? '24h' }) }
      : whatsapp(
          'VISIT_REMINDER',
          // The approved template has one slot for the time; a video call rides along in it.
          buildVisitReminderWhatsAppParameters({ ...base, when: video ? `${when}, by video call${video.url ? ` (${video.url})` : ' on WhatsApp'}` : when }),
        )
  }
  if (delivery.eventType === 'WEEKLY_REPORT') {
    if (delivery.channel !== 'EMAIL' || !metadata.from || !metadata.to) return null
    const report = await weeklyReportFor(delivery.domainId, company.timezone, { from: metadata.from, to: metadata.to })
    const base = company.dashboardBaseUrl.replace(/\/$/, '')
    return {
      channel: 'EMAIL',
      content: buildWeeklyReportEmail({
        companyName: company.name,
        report,
        reportUrl: `${base}/reports?period=custom&from=${metadata.from}&to=${metadata.to}&domain=${delivery.domainId}`,
      }),
    }
  }
  if (delivery.eventType === 'DAILY_DIGEST') {
    if (delivery.channel !== 'EMAIL') return null
    const data = await buildDigestData(delivery.domainId, new Date(), company.timezone)
    return {
      channel: 'EMAIL',
      content: buildDailyDigestEmail({
        companyName: company.name,
        ...data,
        leadsUrl: `${company.dashboardBaseUrl.replace(/\/$/, '')}/leads`,
      }),
    }
  }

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

