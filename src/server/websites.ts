import 'server-only'
import crypto from 'crypto'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { normalizeOrigins } from '@/lib/origins'
import { DEFAULT_AVAILABILITY_RULES } from '@/lib/availability'
import { assertWithinLimit } from '@/server/billing'
import { ensureOwnerWorkspace } from '@/server/workspaces'

const generatePublicKey = () => crypto.randomBytes(18).toString('hex')

export type NewWebsite = {
  name: string
  icon: string | null
  allowedOrigins?: string[]
  timezone?: string
  /** Used only when this creates the user's first workspace (onboarding). */
  workspaceName?: string
}

/**
 * Creates a website (Domain) with its widget channel, chatbot, default hours and
 * starter questions, in the user's own workspace. Creates the workspace (on a
 * trial) the first time, and enforces the plan's website limit under a lock.
 */
export async function createWebsite(dbUser: { id: string; fullname: string }, input: NewWebsite) {
  const domain = input.name
  const domainExists = await client.domain.findFirst({
    where: { name: domain, members: { some: { userId: dbUser.id } } },
    select: { id: true },
  })
  if (domainExists) throw new HttpError(400, 'Domain already exists')

  const publicKey = generatePublicKey()
  return client.$transaction(async (tx) => {
    const workspaceId = await ensureOwnerWorkspace(tx, dbUser, { name: input.workspaceName })
    await assertWithinLimit(workspaceId, 'websites', { db: tx })
    return tx.domain.create({
      data: {
        workspace: { connect: { id: workspaceId } },
        channels: {
          create: {
            workspace: { connect: { id: workspaceId } },
            type: 'WIDGET',
            name: domain,
            externalId: publicKey,
          },
        },
        name: domain,
        icon: input.icon,
        publicKey,
        allowedOrigins: normalizeOrigins(input.allowedOrigins ?? []),
        timezone: input.timezone ?? 'UTC',
        members: { create: { userId: dbUser.id, role: 'OWNER' } },
        chatBot: { create: { welcomeMessage: 'Hi! How can we help you today?' } },
        availabilityRules: { create: DEFAULT_AVAILABILITY_RULES },
        availabilityConfigured: true,
        flowSteps: {
          create: [
            { position: 1, key: 'buy_or_rent', type: 'CHOICE', prompt: 'Are you looking to buy or rent a property?', options: [{ label: 'Buy', value: 'buy', nextStepKey: 'property_type' }, { label: 'Rent', value: 'rent', nextStepKey: 'property_type' }], required: true, mapsTo: 'NONE', isActive: true },
            { position: 2, key: 'property_type', type: 'CHOICE', prompt: 'What type of property interests you?', options: [{ label: 'Apartment', value: 'apartment' }, { label: 'House', value: 'house' }, { label: 'Villa', value: 'villa' }, { label: 'Office', value: 'office' }], required: true, mapsTo: 'NONE', isActive: true },
            { position: 3, key: 'budget', type: 'TEXT', prompt: 'What is your budget range?', options: [], required: true, mapsTo: 'NONE', isActive: true },
            { position: 4, key: 'name', type: 'TEXT', prompt: "May I have your name, please?", options: [], required: true, mapsTo: 'NAME', isActive: true },
            { position: 5, key: 'email', type: 'EMAIL', prompt: 'What is your email address?', options: [], required: true, mapsTo: 'EMAIL', isActive: true },
            { position: 6, key: 'phone', type: 'PHONE', prompt: 'What is your phone number?', options: [], required: true, mapsTo: 'PHONE', isActive: true },
          ],
        },
      },
    })
  })
}
