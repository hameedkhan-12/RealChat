import 'server-only'
import crypto from 'crypto'
import type { Prisma } from '@prisma/client'
import { trialEnd } from '@/server/billing'

type Tx = Prisma.TransactionClient

/** URL-safe, collision-resistant slug; renamed by the owner later. */
export function generateWorkspaceSlug(): string {
  return `ws-${crypto.randomBytes(8).toString('hex')}`
}

/**
 * The workspace a user's new domains belong to: the oldest one they own, or a
 * new one if they own none. Runs inside the caller's transaction so a domain
 * is never created without its workspace.
 */
export async function ensureOwnerWorkspace(
  tx: Tx,
  user: { id: string; fullname: string },
  options: { name?: string; now?: Date } = {}
): Promise<string> {
  const owned = await tx.workspaceMember.findFirst({
    where: { userId: user.id, role: 'OWNER' },
    orderBy: { createdAt: 'asc' },
    select: { workspaceId: true },
  })
  if (owned) return owned.workspaceId

  const workspace = await tx.workspace.create({
    data: {
      name: (options.name?.trim() || `${user.fullname} workspace`).slice(0, 120),
      slug: generateWorkspaceSlug(),
      // New workspaces start a free trial of the Growth features.
      plan: 'TRIAL',
      subscriptionStatus: 'TRIALING',
      trialEndsAt: trialEnd(options.now),
      members: { create: { userId: user.id, role: 'OWNER' } },
    },
    select: { id: true },
  })
  return workspace.id
}

const ROLE_RANK = { VIEWER: 0, AGENT: 1, ADMIN: 2, OWNER: 3 } as const

/**
 * Mirrors a domain membership into the domain's workspace. A user keeps the
 * highest role they hold anywhere in the workspace; this never downgrades.
 */
export async function syncWorkspaceMember(
  tx: Tx,
  input: { domainId: string; userId: string; role: 'OWNER' | 'AGENT' }
): Promise<void> {
  const domain = await tx.domain.findUniqueOrThrow({
    where: { id: input.domainId },
    select: { workspaceId: true },
  })
  const existing = await tx.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: domain.workspaceId, userId: input.userId } },
    select: { id: true, role: true },
  })
  if (!existing) {
    await tx.workspaceMember.create({
      data: { workspaceId: domain.workspaceId, userId: input.userId, role: input.role },
    })
    return
  }
  if (ROLE_RANK[input.role] > ROLE_RANK[existing.role]) {
    await tx.workspaceMember.update({ where: { id: existing.id }, data: { role: input.role } })
  }
}
