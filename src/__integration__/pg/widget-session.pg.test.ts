import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { client } from '@/lib/prisma'
import { GET as getMessages } from '@/app/api/widget/messages/route'
import { POST as createSession } from '@/app/api/widget/session/route'
import { hashToken } from '@/lib/session'
import { decryptWidgetSessionToken } from '@/lib/session-token'
import { uid, seedDomain, cleanup } from './seed'

function sessionRequest(publicKey: string, body: Record<string, unknown> = {}) {
  return new Request('http://localhost/api/widget/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: publicKey, ...body }),
  })
}

function messagesRequest(token: string) {
  return new Request('http://localhost/api/widget/messages', {
    headers: { Authorization: `Bearer ${token}` },
  })
}

describe('widget session (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('TURNSTILE_SECRET_KEY', '')
  })

  afterEach(async () => {
    await cleanup()
  })

  it('persists attribution and derives the tenant from the public key', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })

    const res = await createSession(
      sessionRequest(domain.publicKey, {
        pageUrl: 'https://example.com/pricing',
        utm: { utm_source: 'google', utm_campaign: 'spring' },
        locale: 'ar',
        domainId: 'attacker-domain',
        customerId: 'attacker-customer',
      })
    )
    expect(res.status).toBe(200)
    const json = await res.json()

    const room = await client.chatRoom.findUnique({ where: { id: json.chatRoomId } })
    expect(room?.domainId).toBe(domain.id)
    expect(room?.pageUrl).toBe('https://example.com/pricing')
    expect(room?.utm).toEqual({ utm_source: 'google', utm_campaign: 'spring' })
    expect(room?.locale).toBe('ar')

    const customer = await client.customer.findUnique({ where: { id: room!.customerId } })
    expect(customer?.domainId).toBe(domain.id)
  })

  it('rejects invalid attribution without creating a room', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })
    const before = await client.chatRoom.count({ where: { domainId: domain.id } })

    const res = await createSession(sessionRequest(domain.publicKey, { pageUrl: 'javascript:alert(1)' }))
    expect(res.status).toBe(400)

    const after = await client.chatRoom.count({ where: { domainId: domain.id } })
    expect(after).toBe(before)
  })

  it('restores a valid session and reports consent state', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })

    const created = await createSession(sessionRequest(domain.publicKey))
    const json = await created.json()

    const restored = await getMessages(messagesRequest(json.sessionToken))
    expect(restored.status).toBe(200)
    const restoredJson = await restored.json()
    expect(restoredJson.chatRoomId).toBe(json.chatRoomId)
    expect(restoredJson.consentGiven).toBe(false)

    await client.chatRoom.update({
      where: { id: json.chatRoomId },
      data: { consentAt: new Date() },
    })

    const restoredAgain = await getMessages(messagesRequest(json.sessionToken))
    const againJson = await restoredAgain.json()
    expect(againJson.consentGiven).toBe(true)
  })

  it('rejects an invalid restored token', async () => {
    const res = await getMessages(messagesRequest('definitely-not-a-token'))
    expect(res.status).toBe(401)
  })

  it('returns the same token for a sequential lost-response retry', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })
    const idempotencyKey = uid()

    const first = await createSession(sessionRequest(domain.publicKey, { idempotencyKey }))
    expect(first.status).toBe(200)
    const firstJson = await first.json()

    // Simulate the client never receiving the first response and retrying.
    const second = await createSession(sessionRequest(domain.publicKey, { idempotencyKey }))
    expect(second.status).toBe(200)
    const secondJson = await second.json()

    expect(secondJson.chatRoomId).toBe(firstJson.chatRoomId)
    expect(secondJson.sessionToken).toBe(firstJson.sessionToken)

    const rooms = await client.chatRoom.findMany({ where: { domainId: domain.id } })
    expect(rooms).toHaveLength(1)
    expect(await client.customer.count({ where: { domainId: domain.id } })).toBe(1)

    // The originally issued token is still valid (it was not rotated).
    const restored = await getMessages(messagesRequest(firstJson.sessionToken))
    expect(restored.status).toBe(200)
    expect((await restored.json()).chatRoomId).toBe(firstJson.chatRoomId)
  })

  it('reissues a usable token when an idempotent room has expired', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })
    const idempotencyKey = uid()
    const first = await (
      await createSession(sessionRequest(domain.publicKey, { idempotencyKey }))
    ).json()

    await client.chatRoom.update({
      where: { id: first.chatRoomId },
      data: { lastActivityAt: new Date(Date.now() - 48 * 3_600_000) },
    })

    const retry = await createSession(sessionRequest(domain.publicKey, { idempotencyKey }))
    expect(retry.status).toBe(200)
    const retryJson = await retry.json()
    expect(retryJson.chatRoomId).toBe(first.chatRoomId)
    expect(retryJson.sessionToken).not.toBe(first.sessionToken)

    // A successful initialization response must be immediately usable.
    expect((await getMessages(messagesRequest(retryJson.sessionToken))).status).toBe(200)
    // The expired token was rotated away.
    expect((await getMessages(messagesRequest(first.sessionToken))).status).toBe(401)
  })

  it('returns one stable token to concurrent requests with the same key', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })
    const idempotencyKey = uid()

    const responses = await Promise.all(
      Array.from({ length: 6 }, () =>
        createSession(sessionRequest(domain.publicKey, { idempotencyKey }))
      )
    )

    expect(responses.every((r) => r.status === 200)).toBe(true)
    const payloads = await Promise.all(responses.map((r) => r.json()))
    const first = payloads[0]
    for (const payload of payloads) {
      expect(payload.chatRoomId).toBe(first.chatRoomId)
      expect(payload.sessionToken).toBe(first.sessionToken)
    }

    const rooms = await client.chatRoom.findMany({ where: { domainId: domain.id } })
    expect(rooms).toHaveLength(1)
    expect(await client.customer.count({ where: { domainId: domain.id } })).toBe(1)

    // Every successful response returned the same valid token.
    const restored = await getMessages(messagesRequest(first.sessionToken))
    expect(restored.status).toBe(200)
    expect((await restored.json()).chatRoomId).toBe(first.chatRoomId)
  })

  it('creates a separate room and token for a different idempotency key', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })

    const a = await (
      await createSession(sessionRequest(domain.publicKey, { idempotencyKey: uid() }))
    ).json()
    const b = await (
      await createSession(sessionRequest(domain.publicKey, { idempotencyKey: uid() }))
    ).json()

    expect(a.chatRoomId).not.toBe(b.chatRoomId)
    expect(a.sessionToken).not.toBe(b.sessionToken)

    expect((await (await getMessages(messagesRequest(a.sessionToken))).json()).chatRoomId).toBe(
      a.chatRoomId
    )
    expect((await (await getMessages(messagesRequest(b.sessionToken))).json()).chatRoomId).toBe(
      b.chatRoomId
    )
    expect(await client.chatRoom.count({ where: { domainId: domain.id } })).toBe(2)
  })

  it('isolates the same idempotency key across tenants', async () => {
    const domainA = await seedDomain({ publicKey: uid().replace(/-/g, '') })
    const domainB = await seedDomain({ publicKey: uid().replace(/-/g, '') })
    const idempotencyKey = uid()

    const [a, b] = await Promise.all([
      createSession(sessionRequest(domainA.publicKey, { idempotencyKey })),
      createSession(sessionRequest(domainB.publicKey, { idempotencyKey })),
    ]).then((responses) => Promise.all(responses.map((r) => r.json())))

    expect(a.chatRoomId).not.toBe(b.chatRoomId)
    expect(a.sessionToken).not.toBe(b.sessionToken)

    const restoredA = await (await getMessages(messagesRequest(a.sessionToken))).json()
    const restoredB = await (await getMessages(messagesRequest(b.sessionToken))).json()
    expect(restoredA.chatRoomId).toBe(a.chatRoomId)
    expect(restoredB.chatRoomId).toBe(b.chatRoomId)

    expect(await client.chatRoom.count({ where: { domainId: domainA.id } })).toBe(1)
    expect(await client.chatRoom.count({ where: { domainId: domainB.id } })).toBe(1)
    const roomA = await client.chatRoom.findUnique({ where: { id: a.chatRoomId } })
    const roomB = await client.chatRoom.findUnique({ where: { id: b.chatRoomId } })
    expect(roomA?.domainId).toBe(domainA.id)
    expect(roomB?.domainId).toBe(domainB.id)
  })

  it('rejects an expired session without leaking the room', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })
    const created = await (await createSession(sessionRequest(domain.publicKey))).json()

    await client.chatRoom.update({
      where: { id: created.chatRoomId },
      data: { lastActivityAt: new Date(Date.now() - 48 * 3_600_000) },
    })

    const restored = await getMessages(messagesRequest(created.sessionToken))
    expect(restored.status).toBe(401)
    expect((await restored.json()).error).toBe('SESSION_EXPIRED')
  })

  it('allows concurrent restores with the same token', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })
    const created = await (await createSession(sessionRequest(domain.publicKey))).json()

    // Force the last-activity touch path so concurrent restores contend on it.
    await client.chatRoom.update({
      where: { id: created.chatRoomId },
      data: { lastActivityAt: new Date(Date.now() - 120_000) },
    })

    const responses = await Promise.all(
      Array.from({ length: 8 }, () => getMessages(messagesRequest(created.sessionToken)))
    )
    expect(responses.every((r) => r.status === 200)).toBe(true)
    const payloads = await Promise.all(responses.map((r) => r.json()))
    for (const payload of payloads) expect(payload.chatRoomId).toBe(created.chatRoomId)
  })

  it('stores only an encrypted, recoverable token copy', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })
    const created = await (
      await createSession(sessionRequest(domain.publicKey, { idempotencyKey: uid() }))
    ).json()

    const room = await client.chatRoom.findUnique({ where: { id: created.chatRoomId } })
    expect(room?.sessionTokenHash).toBe(hashToken(created.sessionToken))
    expect(room?.sessionTokenCiphertext).toBeTruthy()
    expect(room?.sessionTokenCiphertext).not.toBe(created.sessionToken)
    expect(room?.sessionTokenCiphertext).not.toContain(created.sessionToken)
    // The plaintext token is nowhere in the persisted row.
    expect(JSON.stringify(room)).not.toContain(created.sessionToken)

    // The server can recover the exact token; tampering fails closed.
    expect(
      decryptWidgetSessionToken(domain.id, created.chatRoomId, room!.sessionTokenCiphertext!)
    ).toBe(created.sessionToken)
    const tampered = room!.sessionTokenCiphertext!.split('.')
    tampered[2] = (tampered[2][0] === 'A' ? 'B' : 'A') + tampered[2].slice(1)
    expect(decryptWidgetSessionToken(domain.id, created.chatRoomId, tampered.join('.'))).toBeNull()
  })

  it('rotates a legacy row once under concurrent retries', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })
    const idempotencyKey = uid()
    const first = await (
      await createSession(sessionRequest(domain.publicKey, { idempotencyKey }))
    ).json()

    // Simulate a row created before encrypted recovery existed.
    await client.chatRoom.update({
      where: { id: first.chatRoomId },
      data: { sessionTokenCiphertext: null },
    })

    const responses = await Promise.all(
      Array.from({ length: 4 }, () =>
        createSession(sessionRequest(domain.publicKey, { idempotencyKey }))
      )
    )
    expect(responses.every((r) => r.status === 200)).toBe(true)
    const payloads = await Promise.all(responses.map((r) => r.json()))
    const rotated = payloads[0]
    for (const payload of payloads) {
      expect(payload.chatRoomId).toBe(first.chatRoomId)
      expect(payload.sessionToken).toBe(rotated.sessionToken)
    }
    expect(rotated.sessionToken).not.toBe(first.sessionToken)

    // The replacement token is valid and the superseded token is gone.
    expect((await getMessages(messagesRequest(rotated.sessionToken))).status).toBe(200)
    expect((await getMessages(messagesRequest(first.sessionToken))).status).toBe(401)

    const room = await client.chatRoom.findUnique({ where: { id: first.chatRoomId } })
    expect(room?.sessionTokenHash).toBe(hashToken(rotated.sessionToken))
    expect(room?.sessionTokenCiphertext).toBeTruthy()
    expect(await client.chatRoom.count({ where: { domainId: domain.id } })).toBe(1)
  })
})
