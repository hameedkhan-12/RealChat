import 'server-only'
import crypto from 'crypto'
import { getEnv } from '@/env'
import {
  decryptSessionToken,
  encryptSessionToken,
  parseSessionTokenKey,
  sessionTokenAad,
} from '@/lib/session'

/**
 * Development/test-only fallback key. Production requires
 * WIDGET_SESSION_TOKEN_KEY (enforced by getEnv), so this value can never be
 * used there. It only keeps local development and tests working without extra
 * setup; restarting the process invalidates previously encrypted retry copies.
 */
const DEVELOPMENT_KEY = crypto
  .createHash('sha256')
  .update('corinna-development-widget-session-token-key')
  .digest()

function getKey(): Buffer {
  const env = getEnv()
  if (env.WIDGET_SESSION_TOKEN_KEY) return parseSessionTokenKey(env.WIDGET_SESSION_TOKEN_KEY)
  if (env.NODE_ENV === 'production') {
    throw new Error('WIDGET_SESSION_TOKEN_KEY is required in production')
  }
  return DEVELOPMENT_KEY
}

/** Encrypts a visitor session token for idempotent retry recovery. */
export function encryptWidgetSessionToken(domainId: string, roomId: string, token: string): string {
  return encryptSessionToken(token, getKey(), sessionTokenAad(domainId, roomId))
}

/**
 * Recovers the exact token previously issued for a room. Returns null when the
 * ciphertext is missing, tampered with, or was encrypted with a different key.
 */
export function decryptWidgetSessionToken(
  domainId: string,
  roomId: string,
  ciphertext: string,
): string | null {
  return decryptSessionToken(ciphertext, getKey(), sessionTokenAad(domainId, roomId))
}
