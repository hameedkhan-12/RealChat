import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()
const DOMAIN_A = '11111111-1111-1111-1111-111111111111'
const DOMAIN_B = '22222222-2222-2222-2222-222222222222'

async function time(fn, n) {
  const lats = []
  for (let i = 0; i < n; i++) {
    const t0 = performance.now()
    await fn()
    lats.push(performance.now() - t0)
  }
  lats.sort((a, b) => a - b)
  const avg = lats.reduce((a, b) => a + b, 0) / lats.length
  const p50 = lats[Math.floor(lats.length * 0.5)]
  const p95 = lats[Math.floor(lats.length * 0.95)]
  return { n, avg: avg.toFixed(2), p50: p50.toFixed(2), p95: p95.toFixed(2), min: lats[0].toFixed(2), max: lats[lats.length - 1].toFixed(2) }
}

async function main() {
  // warmup
  for (let i = 0; i < 20; i++) {
    await prisma.chatRoom.findMany({ where: { domainId: DOMAIN_A }, take: 21, orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }] })
  }

  const inboxA = await time(async () => {
    await prisma.chatRoom.findMany({
      where: { domainId: DOMAIN_A },
      orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }],
      take: 21,
      select: { id: true, status: true, lastActivityAt: true, customer: { select: { id: true, name: true, email: true } } },
    })
  }, 200)

  const inboxB = await time(async () => {
    await prisma.chatRoom.findMany({
      where: { domainId: DOMAIN_B },
      orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }],
      take: 21,
      select: { id: true, status: true, lastActivityAt: true, customer: { select: { id: true, name: true, email: true } } },
    })
  }, 200)

  // Conversation detail: pick a room
  const aRoom = await prisma.chatRoom.findFirst({ where: { domainId: DOMAIN_A }, select: { id: true } })
  const detail = await time(async () => {
    await prisma.chatRoom.findFirst({
      where: { id: aRoom.id, domainId: DOMAIN_A },
      select: { id: true, status: true, assignedToUserId: true, lastActivityAt: true, customer: true, messages: { take: 50, orderBy: { createdAt: 'asc' } } },
    })
  }, 200)

  // Message history retrieval
  const msg = await time(async () => {
    await prisma.chatMessage.findMany({
      where: { chatRoomId: aRoom.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 50,
    })
  }, 200)

  console.log(JSON.stringify({ dataset: '10000 conversations, 100000 messages, 2 domains', warmup: 20, requests: 200, inboxDomainA: inboxA, inboxDomainB: inboxB, detail, messageHistory: msg }, null, 2))
  await prisma.$disconnect()
}

main().catch((e) => { console.error(e); process.exit(1) })