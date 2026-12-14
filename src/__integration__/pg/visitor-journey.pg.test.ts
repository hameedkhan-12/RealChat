import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { POST as session } from '@/app/api/widget/session/route'
import { POST as message } from '@/app/api/widget/message/route'
import { GET as messages } from '@/app/api/widget/messages/route'
import { POST as handoff } from '@/app/api/widget/handoff/route'
import { POST as takeover } from '@/app/api/agent/takeover/route'
import { POST as agentMessage } from '@/app/api/agent/message/route'
import { onCloseConversation } from '@/actions/conversation'
import {
  uid,
  seedDomain,
  seedUser,
  seedDomainMember,
  seedFlowStep,
  cleanup,
  getRoom,
} from './seed'

function jsonReq(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

function withToken(token: string, headers: Record<string, string> = {}) {
  return { authorization: `Bearer ${token}`, 'sec-fetch-site': 'same-origin', ...headers }
}

function setClerk(clerkId: string) {
  vi.mocked(currentUser).mockResolvedValue({ id: clerkId } as any)
}

describe('visitor-to-agent production journey (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(async () => {
    await cleanup()
  })

  it('runs session → consent → questionnaire → AI interruption → handoff → live chat → close', async () => {
    // Widget public keys are hex, not UUIDs (PublicKeySchema).
    const domain = await seedDomain({
      name: 'Journey Realty',
      publicKey: uid().replace(/-/g, ''),
    })
    const agentUser = await seedUser({ fullname: 'Journey Agent' })
    await seedDomainMember({ domainId: domain.id, userId: agentUser.id, role: 'AGENT' })
    await seedFlowStep({
      domainId: domain.id,
      key: 'name',
      position: 1,
      type: 'TEXT',
      prompt: 'What is your name?',
      mapsTo: 'NAME',
    })
    await seedFlowStep({
      domainId: domain.id,
      key: 'email',
      position: 2,
      type: 'EMAIL',
      prompt: 'What is your email?',
      mapsTo: 'EMAIL',
    })

    const idempotencyKey = uid()

    // 1. Visitor initialization. The widget key is the only tenant selector.
    const sessionRes = await session(
      jsonReq(
        'http://localhost/api/widget/session',
        {
          key: domain.publicKey,
          idempotencyKey,
          pageUrl: 'https://example.com/listings/42',
          utm: { utm_source: 'journey-test' },
          locale: 'en',
        },
        { 'sec-fetch-site': 'same-origin' },
      ),
    )
    expect(sessionRes.status).toBe(200)
    const sessionJson = await sessionRes.json()
    expect(sessionJson.ok).toBe(true)
    const token: string = sessionJson.sessionToken
    const roomId: string = sessionJson.chatRoomId
    expect(token).toBeTruthy()
    expect(roomId).toBeTruthy()

    // A lost-response retry resolves to the exact same room and valid token.
    const retryRes = await session(
      jsonReq(
        'http://localhost/api/widget/session',
        { key: domain.publicKey, idempotencyKey },
        { 'sec-fetch-site': 'same-origin' },
      ),
    )
    expect(retryRes.status).toBe(200)
    await expect(retryRes.json()).resolves.toMatchObject({
      ok: true,
      chatRoomId: roomId,
      sessionToken: token,
    })

    const created = await client.chatRoom.findUniqueOrThrow({
      where: { id: roomId },
      include: { customer: true },
    })
    expect(created.domainId).toBe(domain.id)
    expect(created.customer.domainId).toBe(domain.id)
    expect(created.status).toBe('BOT')
    expect(created.pageUrl).toBe('https://example.com/listings/42')
    expect(created.utm).toMatchObject({ utm_source: 'journey-test' })
    expect(created.locale).toBe('en')
    expect(created.sessionTokenHash).not.toBe(token)
    expect(created.sessionTokenCiphertext).toBeTruthy()
    expect(created.sessionTokenCiphertext).not.toContain(token)
    expect(
      await client.chatRoom.count({ where: { domainId: domain.id, idempotencyKey } }),
    ).toBe(1)

    // 2. Consent opens the start menu; choosing "Find a property" posts the
    // first questionnaire prompt.
    const consentRes = await message(
      jsonReq(
        'http://localhost/api/widget/message',
        { kind: 'CONSENT', accepted: true },
        withToken(token),
      ),
    )
    expect(consentRes.status).toBe(200)
    await expect(consentRes.json()).resolves.toMatchObject({
      ok: true,
      flowCompleted: false,
      currentStep: null,
      startMenu: true,
      room: { status: 'BOT' },
    })
    const startRes = await message(
      jsonReq('http://localhost/api/widget/message', { kind: 'START_FLOW' }, withToken(token)),
    )
    expect(startRes.status).toBe(200)
    await expect(startRes.json()).resolves.toMatchObject({
      ok: true,
      flowCompleted: false,
      currentStep: { key: 'name' },
      room: { status: 'BOT' },
    })
    const afterConsent = await client.chatRoom.findUniqueOrThrow({ where: { id: roomId } })
    expect(afterConsent.consentAt).toBeInstanceOf(Date)
    expect(afterConsent.currentStepKey).toBe('name')

    // 3. First answer advances exactly one step.
    const firstAnswer = await message(
      jsonReq(
        'http://localhost/api/widget/message',
        { kind: 'FLOW_ANSWER', stepKey: 'name', answer: 'Ada Visitor' },
        withToken(token),
      ),
    )
    expect(firstAnswer.status).toBe(200)
    await expect(firstAnswer.json()).resolves.toMatchObject({
      ok: true,
      currentStep: { key: 'email' },
      room: { status: 'BOT' },
    })

    // 4. A normal AI question must not corrupt questionnaire progression.
    const questionRes = await message(
      jsonReq(
        'http://localhost/api/widget/message',
        { kind: 'QUESTION', content: 'Do you have parking?' },
        withToken(token),
      ),
    )
    expect(questionRes.status).toBe(200)
    const questionJson = await questionRes.json()
    expect(questionJson.messages).toHaveLength(2)
    expect(questionJson.messages[0].senderType).toBe('VISITOR')
    expect(questionJson.messages[1].senderType).toBe('BOT')
    expect(await getRoom(roomId)).toMatchObject({
      status: 'BOT',
      currentStepKey: 'email',
    })

    // 5. Final answer is persisted before completion is recorded.
    const finalAnswer = await message(
      jsonReq(
        'http://localhost/api/widget/message',
        { kind: 'FLOW_ANSWER', stepKey: 'email', answer: 'ada@example.com' },
        withToken(token),
      ),
    )
    expect(finalAnswer.status).toBe(200)
    await expect(finalAnswer.json()).resolves.toMatchObject({
      ok: true,
      flowCompleted: true,
      currentStep: null,
      room: { status: 'BOT' },
    })
    const responses = await client.customerResponses.findMany({ where: { roomId } })
    expect(responses).toHaveLength(2)
    expect(responses.every((r) => r.answered)).toBe(true)
    const completed = await client.chatRoom.findUniqueOrThrow({ where: { id: roomId } })
    expect(completed.flowCompletedAt).toBeInstanceOf(Date)
    expect(completed.currentStepKey).toBeNull()
    expect(completed.status).toBe('BOT')
    const customer = await client.customer.findUniqueOrThrow({
      where: { id: completed.customerId },
    })
    expect(customer.name).toBe('Ada Visitor')
    expect(customer.email).toBe('ada@example.com')

    // 6. Visitor requests a human; no agent is assigned yet.
    const handoffRes = await handoff(
      jsonReq('http://localhost/api/widget/handoff', {}, withToken(token)),
    )
    expect(handoffRes.status).toBe(200)
    await expect(handoffRes.json()).resolves.toMatchObject({
      ok: true,
      status: 'WAITING_AGENT',
    })
    expect(await getRoom(roomId)).toMatchObject({
      status: 'WAITING_AGENT',
      assignedToUserId: null,
    })

    // 7. Authorized agent takes ownership.
    setClerk(agentUser.clerkId)
    const takeoverRes = await takeover(
      jsonReq('http://localhost/api/agent/takeover', { domainId: domain.id, chatRoomId: roomId }),
    )
    expect(takeoverRes.status).toBe(200)
    expect(await getRoom(roomId)).toMatchObject({
      status: 'LIVE',
      assignedToUserId: agentUser.id,
    })

    // 8. Agent message is persisted with server-controlled sender type.
    const agentSend = await agentMessage(
      jsonReq('http://localhost/api/agent/message', {
        domainId: domain.id,
        chatRoomId: roomId,
        content: 'Hi Ada, I can help with parking.',
        idempotencyKey: 'journey-agent-msg-1',
      }),
    )
    expect(agentSend.status).toBe(200)
    const agentJson = await agentSend.json()
    expect(agentJson.message.senderType).toBe('AGENT')
    expect(agentJson.message.senderUserId).toBe(agentUser.id)

    // 9. Visitor reply in LIVE goes to the agent, never to the AI.
    const visitorSend = await message(
      jsonReq(
        'http://localhost/api/widget/message',
        { kind: 'QUESTION', content: 'Great, is it covered?' },
        withToken(token),
      ),
    )
    expect(visitorSend.status).toBe(200)
    const visitorJson = await visitorSend.json()
    expect(visitorJson.messages).toHaveLength(1)
    expect(visitorJson.messages[0].senderType).toBe('VISITOR')
    const aiAfterLive = await client.chatMessage.count({
      where: { chatRoomId: roomId, senderType: 'BOT', kind: 'AI_ANSWER' },
    })
    expect(aiAfterLive).toBe(1) // only the pre-handoff AI answer

    // 10. Close is terminal and blocks both sides.
    await expect(onCloseConversation(roomId)).resolves.toMatchObject({
      ok: true,
      data: { status: 'CLOSED' },
    })
    expect(await getRoom(roomId)).toMatchObject({
      status: 'CLOSED',
      assignedToUserId: null,
    })

    const closedMessages = await messages(
      new Request('http://localhost/api/widget/messages', {
        headers: { authorization: `Bearer ${token}` },
      }),
    )
    expect(closedMessages.status).toBe(409)
    await expect(closedMessages.json()).resolves.toMatchObject({ error: 'ROOM_CLOSED' })

    const closedVisitorSend = await message(
      jsonReq(
        'http://localhost/api/widget/message',
        { kind: 'QUESTION', content: 'still there?' },
        withToken(token),
      ),
    )
    expect(closedVisitorSend.status).toBe(409)

    const closedAgentSend = await agentMessage(
      jsonReq('http://localhost/api/agent/message', {
        domainId: domain.id,
        chatRoomId: roomId,
        content: 'closed',
      }),
    )
    expect(closedAgentSend.status).toBe(409)

    const afterCloseMessages = await client.chatMessage.count({ where: { chatRoomId: roomId } })
    // consent prompt + first prompt + visitor question + AI answer + agent message + visitor reply
    expect(afterCloseMessages).toBe(6)
  })
})
