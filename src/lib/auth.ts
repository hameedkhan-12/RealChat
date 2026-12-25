import 'server-only'
import { cache } from 'react'
import { unstable_rethrow } from 'next/navigation'
import { auth, currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { AuthError } from '@/lib/errors'

export { AuthError }
export type MinRole = 'OWNER' | 'AGENT'
const roleRank: Record<MinRole, number> = { AGENT: 1, OWNER: 2 }

/**
 * The signed-in Clerk user id, read from the session token. `auth()` verifies
 * the token locally, so this costs no network call, unlike `currentUser()`,
 * which fetches the profile from Clerk's API on every call. Falls back to
 * `currentUser()` where no session middleware ran (scripts, tests).
 * Deduplicated per request.
 */
export const getClerkUserId = cache(async (): Promise<string | null> => {
  try {
    const { userId } = await auth()
    if (userId) return userId
  } catch (e) {
    // Next's own signals (dynamic rendering bail-out and the like) must reach Next.
    unstable_rethrow(e)
    // Otherwise there is no request context (scripts, tests): fall through.
  }
  return (await currentUser())?.id ?? null
})

/** `{ id }` of the signed-in Clerk user without fetching the profile, or null. */
export async function getSignedInClerk(): Promise<{ id: string } | null> {
  const id = await getClerkUserId()
  return id ? { id } : null
}

/**
 * The signed-in user's row with their website memberships, in one query (one
 * database round trip with relationJoins). Shared by everything a page render
 * or action needs about "who is this and which websites can they see", so a
 * page no longer looks the user up three times.
 */
export const loadAccount = cache(async (clerkId: string) => {
  const row = await client.user.findUnique({
    where: { clerkId },
    include: {
      memberships: {
        include: {
          domain: { select: { id: true, name: true, icon: true, publicKey: true, timezone: true, createdAt: true } },
        },
      },
    },
  })
  if (!row) return null
  const { memberships, ...user } = row
  return { user, memberships: memberships ?? [] }
})

/**
 * Returns the signed-in user. Creates the local User row on first sight and
 * backfills a missing email; only those two cases fetch the Clerk profile.
 * Deduplicated per request, so a page and the actions it calls share it.
 */
const emailBackfillTried = new Set<string>()

export const requireUser = cache(async () => {
  const clerkId = await getClerkUserId()
  if (!clerkId) throw new AuthError('UNAUTHORIZED')
  let user = (await loadAccount(clerkId))?.user ?? null
  if (!user) {
    const clerk = await currentUser()
    if (!clerk || clerk.id !== clerkId) throw new AuthError('UNAUTHORIZED')
    const email = clerk.primaryEmailAddress?.emailAddress ?? null
    const fullname = clerk.fullName ?? clerk.firstName ?? email ?? 'User'
    try {
      user = await client.user.create({ data: { clerkId, fullname, email, type: 'owner' } })
    } catch {
      user = await client.user.findUnique({ where: { clerkId } }) // lost a race
    }
  } else if (!user.email && !emailBackfillTried.has(clerkId)) {
    // Backfill the reminder address for users created before P1.2. Tried once
    // per user per process, so a Clerk account without an email does not cost
    // a profile fetch on every request.
    if (emailBackfillTried.size > 10_000) emailBackfillTried.clear()
    emailBackfillTried.add(clerkId)
    const clerk = await currentUser().catch(() => null)
    const email = clerk?.id === clerkId ? clerk.primaryEmailAddress?.emailAddress : undefined
    if (email) {
      try {
        user = await client.user.update({ where: { id: user.id }, data: { email } })
      } catch {
        // A concurrent request may have written it first; the original row is fine.
      }
    }
  }
  if (!user) throw new AuthError('UNAUTHORIZED')
  return { clerkId, user }
})

/** requireUser plus the verified primary email from Clerk, for checks that depend on it. */
export async function requireUserWithEmail() {
  const { user } = await requireUser()
  const clerk = await currentUser()
  if (!clerk) throw new AuthError('UNAUTHORIZED')
  return { user, email: clerk.primaryEmailAddress?.emailAddress?.toLowerCase() ?? null }
}

export async function requireDomainAccess(domainId: string, minRole: MinRole = 'AGENT') {
  const { clerkId, user } = await requireUser()
  // Usually already loaded with the user. Not there: look it up, in case it
  // was created earlier in this same request.
  const loaded = (await loadAccount(clerkId))?.memberships.find((m) => m.domainId === domainId)
  const membership = loaded
    ? (({ domain: _domain, ...row }) => row)(loaded)
    : await client.domainMember.findUnique({
        where: { domainId_userId: { domainId, userId: user.id } },
      })
  if (!membership || roleRank[membership.role] < roleRank[minRole]) throw new AuthError('FORBIDDEN')
  return { user, membership }
}

type ResourceKind = 'chatRoom' | 'booking' | 'customer' | 'flowStep' | 'lead' | 'leadFollowUp' | 'paymentPlan' | 'project' | 'projectApproval' | 'propertyUnit'

async function domainIdOf(kind: ResourceKind, id: string): Promise<string | null> {
  const select = { domainId: true } as const
  switch (kind) {
    case 'chatRoom': return (await client.chatRoom.findUnique({ where: { id }, select }))?.domainId ?? null
    case 'booking': return (await client.booking.findUnique({ where: { id }, select }))?.domainId ?? null
    case 'customer': return (await client.customer.findUnique({ where: { id }, select }))?.domainId ?? null
    case 'flowStep': return (await client.flowStep.findUnique({ where: { id }, select }))?.domainId ?? null
    case 'lead': return (await client.lead.findUnique({ where: { id }, select }))?.domainId ?? null
    case 'paymentPlan': return (await client.paymentPlan.findUnique({ where: { id }, select }))?.domainId ?? null
    case 'leadFollowUp': return (await client.leadFollowUp.findUnique({ where: { id }, select }))?.domainId ?? null
    case 'project': return (await client.realEstateProject.findUnique({ where: { id }, select }))?.domainId ?? null
    case 'projectApproval': return (await client.projectApproval.findUnique({ where: { id }, select }))?.domainId ?? null
    case 'propertyUnit': return (await client.propertyUnit.findUnique({ where: { id }, select }))?.domainId ?? null
  }
}

/** Use when you only have a child id. Missing resource and "not a member" look identical (FORBIDDEN). */
export async function requireResourceAccess(kind: ResourceKind, id: string, minRole: MinRole = 'AGENT') {
  const domainId = await domainIdOf(kind, id)
  if (!domainId) throw new AuthError('FORBIDDEN')
  const access = await requireDomainAccess(domainId, minRole)
  return { ...access, domainId }
}
