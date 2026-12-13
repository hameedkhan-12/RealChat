import 'server-only'
import crypto from 'crypto'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { decryptSecret, encryptSecret } from '@/lib/secret-box'
import { getEnv } from '@/env'
import { GraphError, graphRequest, type FetchLike } from './graph'
import { saveWhatsAppNumber } from './numbers'
import { syncWhatsAppTemplates } from './templates'

/**
 * Embedded Signup v4 completion for a Tech Provider: the browser finishes
 * Meta's flow and hands us a short-lived code (30 s) plus the WABA and phone
 * number the customer picked. We exchange the code for a business token,
 * check that the number belongs to that WABA, subscribe our app to the
 * WABA's webhooks, register the number for Cloud API and store it.
 *
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider
 */

export type EmbeddedSignupInput = {
  code: string
  phoneNumberId: string
  businessAccountId: string
  businessId?: string | null
  /** Existing two-step PIN, for numbers that already have one. */
  pin?: string
}

type PhoneNumber = { id: string; display_phone_number?: string; verified_name?: string; quality_rating?: string }

export type EmbeddedSignupResult = {
  configId: string
  phoneNumberId: string
  displayPhoneNumber: string | null
  registered: boolean
  registrationError: string | null
  templatesSynced: number | null
}

function config() {
  const env = getEnv()
  if (!env.NEXT_PUBLIC_META_APP_ID || !env.WHATSAPP_APP_SECRET) {
    throw new HttpError(503, 'EMBEDDED_SIGNUP_NOT_CONFIGURED')
  }
  return { appId: env.NEXT_PUBLIC_META_APP_ID, appSecret: env.WHATSAPP_APP_SECRET, graphVersion: env.WHATSAPP_GRAPH_VERSION }
}

async function exchangeCode(code: string, fetchImpl?: FetchLike): Promise<string> {
  const { appId, appSecret, graphVersion } = config()
  // The exchange authenticates with the app secret, not a bearer token;
  // graphRequest still sends one, so use the app access token form.
  const res = await graphRequest<{ access_token?: string }>(
    { accessToken: `${appId}|${appSecret}`, graphVersion },
    'oauth/access_token',
    { query: { client_id: appId, client_secret: appSecret, code } },
    fetchImpl
  )
  if (!res.access_token) throw new HttpError(502, 'EMBEDDED_SIGNUP_TOKEN_MISSING')
  return res.access_token
}

export async function completeEmbeddedSignup(
  domainId: string,
  input: EmbeddedSignupInput,
  fetchImpl?: FetchLike
): Promise<EmbeddedSignupResult> {
  const { graphVersion } = config()
  const owner = await client.whatsAppConfig.findUnique({
    where: { phoneNumberId: input.phoneNumberId },
    select: { domainId: true },
  })
  if (owner && owner.domainId !== domainId) throw new HttpError(409, 'PHONE_NUMBER_IN_USE')

  let accessToken: string
  let phone: PhoneNumber | undefined
  try {
    accessToken = await exchangeCode(input.code, fetchImpl)
    const credentials = { accessToken, graphVersion }
    const numbers = await graphRequest<{ data?: PhoneNumber[] }>(
      credentials,
      `${input.businessAccountId}/phone_numbers`,
      { query: { fields: 'id,display_phone_number,verified_name,quality_rating', limit: '100' } },
      fetchImpl
    )
    // The ids come from the browser: only trust a number Meta lists under
    // the WABA this token was granted for.
    phone = numbers.data?.find((n) => n.id === input.phoneNumberId)
    if (!phone) throw new HttpError(400, 'EMBEDDED_SIGNUP_NUMBER_MISMATCH')
    await graphRequest(credentials, `${input.businessAccountId}/subscribed_apps`, { method: 'POST' }, fetchImpl)
  } catch (error) {
    if (error instanceof GraphError) {
      throw new HttpError(502, 'EMBEDDED_SIGNUP_FAILED', { detail: error.message })
    }
    throw error
  }

  // Registration sets a two-step PIN. A number that already has one needs
  // that PIN; failure leaves the number stored but inactive, to retry.
  const pin = input.pin ?? String(crypto.randomInt(0, 1_000_000)).padStart(6, '0')
  let registrationError: string | null = null
  try {
    await graphRequest(
      { accessToken, graphVersion },
      `${input.phoneNumberId}/register`,
      { method: 'POST', body: { messaging_product: 'whatsapp', pin } },
      fetchImpl
    )
  } catch (error) {
    if (!(error instanceof GraphError)) throw error
    registrationError = error.message
    logger.warn('whatsapp number registration failed', { code: error.code })
  }

  const saved = await client.$transaction((tx) =>
    saveWhatsAppNumber(tx, {
      domainId,
      phoneNumberId: input.phoneNumberId,
      businessAccountId: input.businessAccountId,
      businessId: input.businessId ?? null,
      displayPhoneNumber: phone.display_phone_number ?? null,
      verifiedName: phone.verified_name ?? null,
      qualityRating: phone.quality_rating ?? null,
      accessTokenCiphertext: encryptSecret(domainId, accessToken),
      registrationPinCiphertext: registrationError ? null : encryptSecret(domainId, pin),
      onboardedVia: 'EMBEDDED_SIGNUP',
      isActive: registrationError === null,
      lastError: registrationError,
    })
  )

  // Best effort: the number works without templates, and sync can be rerun.
  let templatesSynced: number | null = null
  try {
    templatesSynced = (await syncWhatsAppTemplates(domainId, fetchImpl, input.businessAccountId)).synced
  } catch (error) {
    logger.warn('template sync after embedded signup failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }

  return {
    configId: saved.id,
    phoneNumberId: saved.phoneNumberId,
    displayPhoneNumber: saved.displayPhoneNumber,
    registered: registrationError === null,
    registrationError,
    templatesSynced,
  }
}

/** Retry registration with the PIN the business already set on the number. */
export async function retryNumberRegistration(domainId: string, configId: string, pin: string, fetchImpl?: FetchLike) {
  const { graphVersion } = config()
  const number = await client.whatsAppConfig.findFirst({
    where: { id: configId, domainId },
    select: { id: true, phoneNumberId: true, accessTokenCiphertext: true },
  })
  if (!number) throw new HttpError(404, 'WHATSAPP_NUMBER_NOT_FOUND')
  const accessToken = decryptSecret(domainId, number.accessTokenCiphertext)
  if (!accessToken) throw new HttpError(409, 'WHATSAPP_NOT_CONFIGURED')
  try {
    await graphRequest(
      { accessToken, graphVersion },
      `${number.phoneNumberId}/register`,
      { method: 'POST', body: { messaging_product: 'whatsapp', pin } },
      fetchImpl
    )
  } catch (error) {
    if (error instanceof GraphError) {
      await client.whatsAppConfig.update({ where: { id: number.id }, data: { lastError: error.message } })
      throw new HttpError(502, 'WHATSAPP_REGISTRATION_FAILED', { detail: error.message })
    }
    throw error
  }
  await client.whatsAppConfig.update({
    where: { id: number.id },
    data: {
      isActive: true,
      lastError: null,
      lastVerifiedAt: new Date(),
      registrationPinCiphertext: encryptSecret(domainId, pin),
      channel: { update: { isActive: true } },
    },
  })
}
