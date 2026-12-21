import { PrismaClient } from '@prisma/client'
import { TRANSACTION_OPTIONS, tuneDatabaseUrl } from '@/lib/database-url'

declare global {
  var prisma: PrismaClient | undefined
}

function createClient(): PrismaClient {
  const url = tuneDatabaseUrl(process.env.DATABASE_URL)
  return new PrismaClient({
    ...(url ? { datasources: { db: { url } } } : {}),
    transactionOptions: TRANSACTION_OPTIONS,
  })
}

export const client = globalThis.prisma || createClient()
if (process.env.NODE_ENV !== 'production') globalThis.prisma = client
