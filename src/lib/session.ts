import crypto from 'crypto'

const TOKEN_CIPHER_VERSION = 'v1'
const TOKEN_CIPHER_ALGORITHM = 'aes-256-gcm'
const TOKEN_KEY_BYTES = 32
const TOKEN_IV_BYTES = 12
const TOKEN_TAG_BYTES = 16

export function createSessionToken() {
  const token = crypto.randomBytes(32).toString('hex')
  const hash = hashToken(token)
  return { token, hash }
}

/**
 * Parses a 32-byte widget session encryption key supplied as base64/base64url
 * or 64-character hex. Throws a descriptive error for any other shape so a
 * misconfigured deployment fails closed instead of silently using a bad key.
 */
export function parseSessionTokenKey(raw: string): Buffer {
  const value = raw.trim()
  let key: Buffer
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    key = Buffer.from(value, 'hex')
  } else {
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
      throw new Error('WIDGET_SESSION_TOKEN_KEY must be base64/base64url or 64-character hex')
    }
    key = Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
  }
  if (key.length !== TOKEN_KEY_BYTES) {
    throw new Error(`WIDGET_SESSION_TOKEN_KEY must decode to ${TOKEN_KEY_BYTES} bytes (got ${key.length})`)
  }
  return key
}

/** Additional authenticated data binds a ciphertext to one tenant + room. */
export function sessionTokenAad(domainId: string, roomId: string): string {
  return `widget-session:${domainId}:${roomId}`
}

/**
 * Encrypts a session token with AES-256-GCM. The random IV makes every
 * ciphertext unique, so storing it does not make tokens guessable and does not
 * leak equality between rooms.
 */
export function encryptSessionToken(token: string, key: Buffer, aad: string): string {
  const iv = crypto.randomBytes(TOKEN_IV_BYTES)
  const cipher = crypto.createCipheriv(TOKEN_CIPHER_ALGORITHM, key, iv)
  cipher.setAAD(Buffer.from(aad, 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [
    TOKEN_CIPHER_VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.')
}

/**
 * Decrypts a stored session token. Returns null for any malformed, tampered,
 * wrong-key or wrong-room payload; callers must treat null as "no recoverable
 * token" and rotate under a row lock.
 */
export function decryptSessionToken(payload: string, key: Buffer, aad: string): string | null {
  try {
    const parts = payload.split('.')
    if (parts.length !== 4) return null
    const [version, ivPart, tagPart, cipherPart] = parts
    if (version !== TOKEN_CIPHER_VERSION || !ivPart || !tagPart || !cipherPart) return null
    const iv = Buffer.from(ivPart, 'base64url')
    const tag = Buffer.from(tagPart, 'base64url')
    const ciphertext = Buffer.from(cipherPart, 'base64url')
    if (iv.length !== TOKEN_IV_BYTES || tag.length !== TOKEN_TAG_BYTES) return null
    const decipher = crypto.createDecipheriv(TOKEN_CIPHER_ALGORITHM, key, iv)
    decipher.setAAD(Buffer.from(aad, 'utf8'))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

export function hashToken(token: string) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

export function safeEqual(a: string, b: string) {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

export function getBearerToken(req: Request) {
  const auth = req.headers.get('authorization') || req.headers.get('Authorization') || ''
  if (!auth.toLowerCase().startsWith('bearer ')) return null
  return auth.slice(7).trim() || null
}
