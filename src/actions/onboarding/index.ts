'use server'

import { z } from 'zod'
import { client } from '@/lib/prisma'
import { action } from '@/lib/action'
import { requireUser } from '@/lib/auth'
import { isValidTimezone } from '@/lib/analytics-range'
import { createWebsite } from '@/server/websites'
import { isWebsiteHost, normalizeWebsiteHost } from '@/lib/origins'

const OnboardingSchema = z.object({
  companyName: z.string().trim().min(2, 'Enter your company name').max(120),
  website: z
    .string()
    .transform(normalizeWebsiteHost)
    .refine(isWebsiteHost, 'Enter a website like example.com'),
  timezone: z.string().refine(isValidTimezone, 'Choose a time zone'),
})
export type OnboardingInput = z.input<typeof OnboardingSchema>

/**
 * First run for a new account: creates the agency's workspace (on a free
 * trial) and its first website with sensible defaults, then marks the
 * workspace as set up. Running it again once the user has a website is a no-op.
 */
export const onCompleteOnboarding = async (input: OnboardingInput) =>
  action(async () => {
    const { user } = await requireUser()
    const data = OnboardingSchema.parse(input)

    const existing = await client.domainMember.findFirst({
      where: { userId: user.id },
      select: { domainId: true },
    })
    if (existing) return { domainId: existing.domainId, created: false }

    const domain = await createWebsite(user, {
      name: data.website,
      icon: null,
      timezone: data.timezone,
      workspaceName: data.companyName,
      allowedOrigins: [`https://${data.website}`, `https://www.${data.website}`],
    })
    await client.workspace.updateMany({
      where: { id: domain.workspaceId, onboardedAt: null },
      data: { onboardedAt: new Date() },
    })
    return { domainId: domain.id, created: true }
  })
