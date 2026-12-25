import { onGetCustomerAnswers } from '@/actions/conversation'
import { onGetLeadDetail } from '@/actions/leads'
import { onGetLeadCommunications } from '@/actions/communications'
import { onGetPaymentPlanPanel } from '@/actions/payment-plans'
import { CustomerPanel } from '@/components/dashboard/conversations/customer-panel'
import { LeadPanel } from '@/components/dashboard/conversations/lead-panel'
import { loadConversationLeadPanel } from '@/server/conversations/lead-panel'
import { client } from '@/lib/prisma'
import { LeadDetailClient } from '@/components/dashboard/leads/lead-detail-client'
import { notFound, redirect } from 'next/navigation'
import { onGetLeadDuplicates } from '@/actions/leads/duplicates'
import { DuplicateBanner } from '@/components/dashboard/leads/duplicates'
import React from 'react'

type PageProps = {
  params: Promise<{ leadId: string }>
}

export default async function LeadDetailPage({ params }: PageProps) {
  const { leadId } = await params

  const [detailRes, answersRes, communicationsRes, plansRes] = await Promise.all([
    onGetLeadDetail(leadId),
    onGetCustomerAnswers(leadId),
    onGetLeadCommunications(leadId),
    onGetPaymentPlanPanel(leadId),
  ])

  if (!detailRes?.ok) notFound()
  const detail = detailRes.data as any
  if (!detail?.customer) notFound()
  // Merged into another buyer: everything lives there now.
  if (detail.customer.mergedIntoCustomerId) redirect(`/leads/${detail.customer.mergedIntoCustomerId}`)
  const duplicates = detail.lead?.id ? await onGetLeadDuplicates(detail.lead.id) : null

  const answers = answersRes?.ok ? (answersRes.data as any) : null
  const questions = answers?.questions ?? []
  const rooms = detail.rooms ?? []

  const candidateRooms = detail.selectedRoomId
    ? [rooms.find((r: any) => r.id === detail.selectedRoomId), ...rooms]
    : rooms
  const latestRoom = candidateRooms.find(Boolean) ?? null
  const flowCompletedAt =
    rooms.find((r: any) => r.id === detail.selectedRoomId && r.flowCompletedAt)?.flowCompletedAt ??
    rooms.find((r: any) => r.flowCompletedAt)?.flowCompletedAt ??
    null

  // The side panel is the inbox's, built around the lead's latest conversation.
  const roomMeta = latestRoom?.id
    ? await client.chatRoom.findUnique({ where: { id: latestRoom.id }, select: { domainId: true, domain: { select: { timezone: true } } } })
    : null
  const timeZone = roomMeta?.domain.timezone ?? 'UTC'
  const panel = roomMeta ? await loadConversationLeadPanel(latestRoom.id, roomMeta.domainId) : null

  const customer = {
    id: detail.customer.id,
    email: detail.customer.email,
    name: detail.customer.name,
    phone: detail.customer.phone,
    consentAt: detail.customer.consentAt,
    chatRooms: rooms,
  }

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex-1 overflow-y-auto">
          {duplicates?.ok && (
            <DuplicateBanner
              key={`duplicates-${detail.lead.id}`}
              leadId={detail.lead.id}
              matches={duplicates.data.matches}
              canMerge={duplicates.data.canMerge}
            />
          )}
          <LeadDetailClient
            key={detail.lead?.id ?? 'new-lead'}
            customer={detail.customer}
            lead={detail.lead}
            selectedRoomId={detail.selectedRoomId}
            role={detail.role}
            currentUserId={detail.currentUserId}
            members={detail.members ?? []}
            communications={
              communicationsRes?.ok
                ? (communicationsRes.data as any)
                : { deliveries: [], whatsapp: null }
            }
            paymentPlans={plansRes?.ok ? plansRes.data : null}
            timeZone={timeZone}
          />
        </div>
        <div className="hidden w-[320px] shrink-0 overflow-hidden border-l xl:block">
          {panel ? (
            <LeadPanel
              key={latestRoom.id}
              mode="lead"
              roomId={latestRoom.id}
              role={detail.role}
              panel={panel}
              project={latestRoom.project ?? null}
              qualification={latestRoom.qualification ?? null}
              questions={questions}
              flowCompletedAt={flowCompletedAt}
              timeZone={timeZone}
            />
          ) : (
            <CustomerPanel
              customer={customer}
              questions={questions}
              flowCompletedAt={flowCompletedAt}
              roomId={latestRoom?.id}
              project={latestRoom?.project ?? null}
              qualification={latestRoom?.qualification ?? null}
              canEditQualification={Boolean(latestRoom?.id)}
            />
          )}
        </div>
    </div>
  )
}
