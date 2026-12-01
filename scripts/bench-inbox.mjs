import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient({ log: ['query'] })

const DOMAIN_A = '11111111-1111-1111-1111-111111111111'
const DOMAIN_B = '22222222-2222-2222-2222-222222222222'

async function seed() {
  for (const [id, name, pk] of [[DOMAIN_A, 'Bench Domain A', 'benchpubkeyA'], [DOMAIN_B, 'Bench Domain B', 'benchpubkeyB']]) {
    await prisma.domain.upsert({ where: { id }, update: {}, create: { id, name, publicKey: pk + '1234567890abcdef1234567890ab', timezone: 'UTC' } })
  }
  const customerIdsA = [], customerIdsB = []
  for (let i = 0; i < 50; i++) {
    const c = await prisma.customer.create({ data: { domainId: DOMAIN_A, name: `A Customer ${i}`, email: `a${i}@example.com` } })
    customerIdsA.push(c.id)
  }
  for (let i = 0; i < 50; i++) {
    const c = await prisma.customer.create({ data: { domainId: DOMAIN_B, name: `B Customer ${i}`, email: `b${i}@example.com` } })
    customerIdsB.push(c.id)
  }
  const statuses = ['BOT', 'WAITING_AGENT', 'LIVE', 'CLOSED']
  console.log('Seeding 10000 conversations (2 domains)...')
  const roomIds = []
  for (let i = 0; i < 10000; i++) {
    const domainId = i % 2 === 0 ? DOMAIN_A : DOMAIN_B
    const customerIds = i % 2 === 0 ? customerIdsA : customerIdsB
    const r = await prisma.chatRoom.create({
      data: {
        domainId,
        customerId: customerIds[i % customerIds.length],
        status: statuses[i % statuses.length],
        lastActivityAt: new Date(Date.now() - Math.floor(Math.random() * 30) * 86400000),
        assignedToUserId: null,
      },
    })
    roomIds.push(r.id)
  }
  console.log('Seeding 100000 messages...')
  const batchSize = 1000
  for (let b = 0; b < 100000; b += batchSize) {
    const data = []
    for (let j = 0; j < batchSize && b + j < 100000; j++) {
      const idx = b + j
      data.push({
        chatRoomId: roomIds[idx % roomIds.length],
        message: `message ${idx}`,
        senderType: idx % 2 === 0 ? 'VISITOR' : 'BOT',
        createdAt: new Date(Date.now() - Math.floor(Math.random() * 30) * 86400000),
      })
    }
    await prisma.chatMessage.createMany({ data })
    if (b % 10000 === 0) console.log('  messages', b)
  }
  console.log('Seed done')
}

async function runExplain() {
  // Representative inbox query (matches onGetDomainChatRooms without search/filter)
  const sql = `
    EXPLAIN (ANALYZE, BUFFERS)
    SELECT r.id, r.status, r."createdAt", r."lastActivityAt", r."consentAt", r."flowCompletedAt", r."pageUrl", r."assignedToUserId",
           c.id, c.email, c.name, c.phone
    FROM "ChatRoom" r
    JOIN "Customer" c ON c.id = r."customerId"
    WHERE r."domainId" = $1::uuid
    ORDER BY r."lastActivityAt" DESC, r.id ASC
    LIMIT 21;
  `
  const result = await prisma.$queryRawUnsafe(sql, DOMAIN_ID)
  console.log('EXPLAIN RESULT:')
  for (const row of result) console.log(row['QUERY PLAN'])
}

async function main() {
  const arg = process.argv[2]
  if (arg === 'seed') await seed()
  else if (arg === 'explain') await runExplain()
  else { console.log('Usage: node scripts/bench-inbox.mjs seed|explain'); process.exit(1) }
  await prisma.$disconnect()
}

main().catch((e) => { console.error(e); process.exit(1) })