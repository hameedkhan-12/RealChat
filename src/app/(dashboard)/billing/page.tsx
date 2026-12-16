import { onGetBilling } from '@/actions/billing'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { BillingClient } from './billing-client'

type BillingPageProps = { searchParams: Promise<{ domain?: string }> }

/** Plan, usage and upgrades for the current website's workspace. */
export default async function BillingPage({ searchParams }: BillingPageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const res = await onGetBilling(website.id)
  return (
    <PageContainer>
      {res.ok ? (
        <BillingClient key={website.id} domainId={website.id} initial={res.data} />
      ) : (
        <p role="alert" className="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground">
          Billing could not be loaded. Refresh the page to try again.
        </p>
      )}
    </PageContainer>
  )
}
