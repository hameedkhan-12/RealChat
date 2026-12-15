import Link from 'next/link'
import { onGetCurrentDomainInfo } from '@/actions/settings'
import SettingsForm from '@/components/forms/settings/form'
import { PageContainer } from '@/components/shell/page'

const DomainSettingsPage = async ({ params }: { params: Promise<{ domain: string }> }) => {
  const { domain } = await params
  const info = await onGetCurrentDomainInfo(domain)
  if (!info || !info.domains?.length) {
    return (
      <PageContainer>
        <div className="rounded-2xl border border-dashed bg-card px-6 py-14 text-center">
          <p className="text-base font-semibold">Website not found</p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
            We couldn&apos;t load settings for &quot;{domain}&quot;. It may not exist, or you may not be a member of it.
          </p>
          <Link href="/dashboard" className="mt-4 inline-block text-sm font-medium text-primary hover:underline">
            Back to dashboard
          </Link>
        </div>
      </PageContainer>
    )
  }
  const d = info.domains[0] as any
  return (
    <PageContainer>
      <SettingsForm
        id={d.id}
        name={d.name}
        plan={'STANDARD'}
        chatBot={d.chatBot}
        role={d.role}
        notifications={{
          notificationEmails: d.notificationEmails ?? [],
          whatsappLeadRecipients: d.whatsappLeadRecipients ?? [],
          notifyNewLeadEmail: d.notifyNewLeadEmail,
          notifyNewLeadWhatsApp: d.notifyNewLeadWhatsApp,
          notifyLeadAssigned: d.notifyLeadAssigned,
          notifyFollowUpReminders: d.notifyFollowUpReminders,
          sendVisitorConfirmation: d.sendVisitorConfirmation,
        }}
        whatsapp={d.whatsapp}
      />
    </PageContainer>
  )
}

export default DomainSettingsPage
