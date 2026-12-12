import { onGetCustomerAnswers } from '@/actions/conversation'
import { onGetLeadDetail } from '@/actions/leads'
import { onGetLeadCommunications } from '@/actions/communications'
import InfoBar from '@/components/infobar'
import { CustomerPanel } from '@/components/dashboard/conversations/customer-panel'
import { LeadDetailClient } from '@/components/dashboard/leads/lead-detail-client'
import { notFound } from 'next/navigation'
import React from 'react'

type PageProps = {
  params: Promise<{ leadId: string }>
}

export default async function LeadDetailPage({ params }: PageProps) {
  const { leadId } = await params

  const [detailRes, answersRes, communicationsRes] = await Promise.all([
    onGetLeadDetail(leadId),
    onGetCustomerAnswers(leadId),
    onGetLeadCommunications(leadId),
  ])

  if (!detailRes?.ok) notFound()
  const detail = detailRes.data as any
  if (!detail?.customer) notFound()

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

  const customer = {
    id: detail.customer.id,
    email: detail.customer.email,
    name: detail.customer.name,
    phone: detail.customer.phone,
    consentAt: detail.customer.consentAt,
    chatRooms: rooms,
  }

  return (
    <div className="w-full h-full flex flex-col">
      <InfoBar />
      <div className="flex-1 flex overflow-hidden border-r border-border">
        <div className="flex-1 overflow-y-auto">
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
          />
        </div>
        <div className="w-80 shrink-0 overflow-hidden">
          <CustomerPanel
            customer={customer}
            questions={questions}
            flowCompletedAt={flowCompletedAt}
            roomId={latestRoom?.id}
            project={latestRoom?.project ?? null}
            qualification={latestRoom?.qualification ?? null}
            canEditQualification={Boolean(latestRoom?.id)}
          />
        </div>
      </div>
    </div>
  )
}
