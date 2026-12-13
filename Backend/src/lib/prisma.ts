import { PrismaClient } from '../generated/prisma';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { logger } from '../utils/logger';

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

const globalForPrisma = global as unknown as {
  prisma: PrismaClient | undefined;
  pgPool: Pool | undefined;
};

function createPrismaResources(): { prisma: PrismaClient; pool: Pool } {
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

  // Prevent unhandled 'error' events on idle clients from crashing Node
  pool.on('error', (err) => {
    logger.error('db', 'Unexpected PostgreSQL pool error on idle client', {
      error: err.message,
    });
  });

  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  return { prisma, pool };
}

const resources =
  globalForPrisma.prisma && globalForPrisma.pgPool
    ? { prisma: globalForPrisma.prisma, pool: globalForPrisma.pgPool }
    : createPrismaResources();

export const prisma: PrismaClient = resources.prisma;
const pgPool: Pool = resources.pool;

if (process.env['NODE_ENV'] !== 'production') {
  globalForPrisma.prisma = prisma;
  globalForPrisma.pgPool = pgPool;
}

export async function closeDatabase(): Promise<void> {
  await prisma.$disconnect();
  await pgPool.end();
}

export default prisma;
