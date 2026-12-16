import { PrismaClient } from '@prisma/client'
import { tuneDatabaseUrl } from '@/lib/database-url'

declare global {
  var prisma: PrismaClient | undefined
}

function createClient(): PrismaClient {
  const url = tuneDatabaseUrl(process.env.DATABASE_URL)
  return url ? new PrismaClient({ datasources: { db: { url } } }) : new PrismaClient()
}

export const client = globalThis.prisma || createClient()
if (process.env.NODE_ENV !== 'production') globalThis.prisma = client
