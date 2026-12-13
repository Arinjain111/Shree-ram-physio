import { PrismaClient } from '../generated/prisma';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

/**
 * Determines whether the connection string targets a remote PostgreSQL host
 * (e.g. Supabase Supavisor / direct) rather than local Docker or localhost.
 */
function isRemotePostgres(dbUrl: string): boolean {
  try {
    const parsed = new URL(dbUrl);
    const host = parsed.hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1' && host !== 'postgres';
  } catch {
    return false;
  }
}

/**
 * Creates a Prisma client backed by `pg.Pool` and `@prisma/adapter-pg`.
 * Works with both local Docker PostgreSQL and Supabase (Supavisor pooler or direct).
 */
function createPrismaClient(): PrismaClient {
  const dbUrl = process.env['DATABASE_URL'] ?? '';

  if (dbUrl.startsWith('prisma://')) {
    throw new Error(
      'Invalid DATABASE_URL: prisma:// (Prisma Accelerate) is retired and no longer supported. Use a postgresql:// connection string (e.g. Supabase Supavisor pooler).'
    );
  }

  const pool = new Pool({
    connectionString: dbUrl,
    max: Number(process.env['DB_POOL_MAX'] || 5),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(isRemotePostgres(dbUrl) ? { ssl: { rejectUnauthorized: false } } : {}),
  });

  const adapter = new PrismaPg(pool);
  return new PrismaClient({ adapter });
}

// Prevent multiple PrismaClient instances in development (hot-reload safe).
const globalForPrisma = global as unknown as { prisma: PrismaClient };

export const prisma: PrismaClient =
  globalForPrisma.prisma ?? createPrismaClient();

if (process.env['NODE_ENV'] !== 'production') {
  globalForPrisma.prisma = prisma;
}

export default prisma;
