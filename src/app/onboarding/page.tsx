import { redirect } from 'next/navigation'
import { client } from '@/lib/prisma'
import { requireUser } from '@/lib/auth'
import { OnboardingForm } from './onboarding-form'

export const metadata = { title: 'Set up your workspace · RealChat' }

/** First run: a new account names its agency and adds its website. */
export default async function OnboardingPage() {
  const { user } = await requireUser().catch(() => redirect('/auth/sign-in'))
  const member = await client.domainMember.findFirst({ where: { userId: user.id }, select: { id: true } })
  if (member) redirect('/dashboard')

  return (
    <main className="flex min-h-dvh items-center justify-center bg-muted/40 px-4 py-10">
      <OnboardingForm firstName={user.fullname.split(' ')[0] ?? ''} />
    </main>
  )
}
