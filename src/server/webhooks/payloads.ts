import 'server-only'
import type { Prisma } from '@prisma/client'
import { getEnv } from '@/env'

type Db = Prisma.TransactionClient

function conversationUrl(roomId: string): string {
  return `${getEnv().NEXT_PUBLIC_APP_URL.replace(/\/$/, '')}/conversations/${roomId}`
}

/**
 * Everything a CRM needs to create or update a lead without calling back:
 * contact, qualification answers, project, owner and where the lead came from.
 */
export async function leadSnapshot(db: Db, leadId: string) {
  const lead = await db.lead.findUnique({
    where: { id: leadId },
    select: {
      id: true,
      status: true,
      lostReason: true,
      convertedAt: true,
      createdAt: true,
      updatedAt: true,
      roomId: true,
      customer: { select: { id: true, name: true, email: true, phone: true } },
      project: { select: { id: true, name: true } },
      assignedTo: { select: { fullname: true, email: true } },
      room: {
        select: {
          channel: true,
          pageUrl: true,
          landingPath: true,
          referrer: true,
          utm: true,
          gclid: true,
          fbclid: true,
          responses: {
            orderBy: { createdAt: 'asc' },
            select: { stepKey: true, question: true, answered: true },
          },
        },
      },
    },
  })
  if (!lead) return null
  const qualification = await db.leadQualification.findUnique({
    where: { roomId: lead.roomId },
    select: { propertyType: true, budget: true, purpose: true, timeline: true, contactPreference: true, status: true },
  })
  return {
    lead: {
      id: lead.id,
      status: lead.status,
      lostReason: lead.lostReason,
      convertedAt: lead.convertedAt?.toISOString() ?? null,
      createdAt: lead.createdAt.toISOString(),
      updatedAt: lead.updatedAt.toISOString(),
      contact: lead.customer,
      project: lead.project,
      assignedTo: lead.assignedTo ? { name: lead.assignedTo.fullname, email: lead.assignedTo.email } : null,
      qualification,
      answers: lead.room.responses.map((q) => ({ key: q.stepKey, question: q.question, answer: q.answered })),
      source: {
        channel: lead.room.channel,
        pageUrl: lead.room.pageUrl,
        landingPath: lead.room.landingPath,
        referrer: lead.room.referrer,
        utm: lead.room.utm ?? null,
        gclid: lead.room.gclid,
        fbclid: lead.room.fbclid,
      },
      conversationUrl: conversationUrl(lead.roomId),
    },
  }
}

export async function roomSnapshot(db: Db, roomId: string) {
  const room = await db.chatRoom.findUnique({
    where: { id: roomId },
    select: {
      id: true,
      channel: true,
      status: true,
      pageUrl: true,
      customer: { select: { id: true, name: true, email: true, phone: true } },
      lead: { select: { id: true } },
    },
  })
  if (!room) return null
  return {
    conversation: {
      id: room.id,
      channel: room.channel,
      status: room.status,
      pageUrl: room.pageUrl,
      url: conversationUrl(room.id),
    },
    contact: room.customer,
    leadId: room.lead?.id ?? null,
  }
}

export async function bookingSnapshot(db: Db, bookingId: string) {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      status: true,
      startsAt: true,
      endsAt: true,
      name: true,
      email: true,
      phone: true,
      visitorTimezone: true,
      mode: true,
      meetingUrl: true,
      createdAt: true,
      customerId: true,
    },
  })
  if (!booking) return null
  return {
    booking: {
      id: booking.id,
      status: booking.status,
      startsAt: booking.startsAt.toISOString(),
      endsAt: booking.endsAt.toISOString(),
      visitorTimezone: booking.visitorTimezone,
      mode: booking.mode,
      meetingUrl: booking.meetingUrl,
      createdAt: booking.createdAt.toISOString(),
      contact: { id: booking.customerId, name: booking.name, email: booking.email, phone: booking.phone },
    },
  }
}
