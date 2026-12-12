import 'server-only'
import crypto from 'crypto'
import { getEnv } from '@/env'
import {
  decryptSessionToken,
  encryptSessionToken,
  parseSessionTokenKey,
} from '@/lib/session'

/**
 * Encryption key for provider credentials stored in the database.
 *
 * `COMMUNICATION_SECRET_KEY` is preferred. When it is not configured the widget
 * session key is expanded into a separate key, so existing deployments do not
 * need a new mandatory secret. Production already requires the widget key.
 */
const DEVELOPMENT_KEY = crypto
  .createHash('sha256')
  .update('corinna-development-communication-secret-key')
  .digest()

function getKey(): Buffer {
  const env = getEnv()
  if (env.COMMUNICATION_SECRET_KEY) {
    try {
      return parseSessionTokenKey(env.COMMUNICATION_SECRET_KEY)
    } catch {
      throw new Error('COMMUNICATION_SECRET_KEY must be a 32-byte base64/base64url or hex key')
    }
  }
  if (env.WIDGET_SESSION_TOKEN_KEY) {
    return crypto
      .createHash('sha256')
      .update('communications:')
      .update(parseSessionTokenKey(env.WIDGET_SESSION_TOKEN_KEY))
      .digest()
  }
  if (env.NODE_ENV === 'production') {
    throw new Error('COMMUNICATION_SECRET_KEY (or WIDGET_SESSION_TOKEN_KEY) is required in production')
  }
  return DEVELOPMENT_KEY
}

function aad(domainId: string): string {
  return `communication-secret:${domainId}`
}

export function encryptSecret(domainId: string, value: string): string {
  return encryptSessionToken(value, getKey(), aad(domainId))
}

/** Returns null for malformed, tampered or wrong-key ciphertext. */
export function decryptSecret(domainId: string, ciphertext: string): string | null {
  return decryptSessionToken(ciphertext, getKey(), aad(domainId))
}
