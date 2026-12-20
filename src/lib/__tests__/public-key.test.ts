import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PUBLIC_KEY_RE } from '@/lib/public-key'
import { PublicKeySchema } from '@/lib/validation'

const HEX = 'a'.repeat(36)
const UUID = '6667aa94-ab8a-4234-9433-d0473807e60f'

describe('widget public keys', () => {
  it('accepts new hex keys and older UUID keys', () => {
    for (const key of [HEX, UUID, UUID.toUpperCase()]) {
      expect(PUBLIC_KEY_RE.test(key)).toBe(true)
      expect(PublicKeySchema.safeParse(key).success).toBe(true)
    }
  })

  it('rejects anything else', () => {
    for (const key of ['', 'abc', `${UUID}-x`, '6667aa94ab8a-4234-9433-d0473807e60f', '<script>', 'g'.repeat(36)]) {
      expect(PUBLIC_KEY_RE.test(key)).toBe(false)
    }
  })

  it('embed.js uses the same rule', () => {
    const embed = readFileSync(path.join(process.cwd(), 'public/embed.js'), 'utf8')
    expect(embed).toContain(PUBLIC_KEY_RE.source)
  })
})
