import dotenv from 'dotenv';
dotenv.config();

import express, { Express, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import syncRoutes from './routes/syncPrisma';
import patientRoutes from './routes/patient';
import invoiceRoutes from './routes/invoice';
import sessionRoutes from './routes/session';
import treatmentPresetRoutes from './routes/treatmentPreset';
import clinicalRoutes from './routes/clinical';
import resetRoutes from './routes/reset';
import type { Server } from 'http';
import prisma, { closeDatabase } from './lib/prisma';
import { errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { requireApiKey } from './middleware/auth';
import { logger } from './utils/logger';

const app: Express = express();
const PORT = process.env.PORT || 3000;

// Trust proxy - Required for Azure App Service
// Set to 1 to trust the first hop (Azure App Service)
app.set('trust proxy', 1);

// Middleware
app.use(helmet());
app.use(cors({
  origin: process.env.ALLOWED_ORIGINS?.split(',').filter(Boolean) || false,
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Request access log (after body parsing so we can log safe body summaries)
app.use(requestLogger);

// Rate limiting with custom key generator for Azure App Service
const RATE_LIMIT_WINDOW_MS = Number(process.env.RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000);
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX || 100);

const rateLimitConfig = {
  windowMs: RATE_LIMIT_WINDOW_MS,
  message: 'Too many requests from this IP, please try again later.',
  keyGenerator: (req: Request): string => {
    const forwardedFor = req.headers['x-forwarded-for'];
    if (forwardedFor) {
      const ips = Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor;
      const clientIp = ips?.split(',')[0]?.trim()?.split(':')[0];
      if (clientIp) return clientIp;
    }
    const ip = req.ip || 'unknown';
    const cleanIp = ip.includes(':') ? ip.split(':')[0] : ip;
    return cleanIp || 'unknown';
  },
  validate: {
    trustProxy: false,
    xForwardedForHeader: false,
  },
};

// Sync endpoint: higher limit (large payloads, frequent sync checks)
const syncLimiter = rateLimit({ ...rateLimitConfig, windowMs: 15 * 60 * 1000, max: 300 });

// Standard endpoints: normal limit (skip routes that have their own dedicated limiters)
const standardLimiter = rateLimit({
  ...rateLimitConfig,
  max: RATE_LIMIT_MAX,
  skip: (req: Request) =>
    req.originalUrl.startsWith('/api/sync') || req.originalUrl.startsWith('/api/database'),
});

// Reset endpoint: very strict limit (dangerous operation)
const resetLimiter = rateLimit({ ...rateLimitConfig, windowMs: 60 * 60 * 1000, max: 5 });

app.use('/api/sync', syncLimiter);
app.use('/api/database', resetLimiter);
app.use('/api/', standardLimiter);

// Health check (lightweight liveness probe for Docker / Azure)
app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'healthy', timestamp: new Date().toISOString() });
});

// Readiness check (verifies PostgreSQL connectivity)
app.get('/health/ready', async (_req: Request, res: Response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ready', timestamp: new Date().toISOString() });
  } catch (error) {
    logger.error('db', 'Readiness check failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(503).json({ status: 'unavailable', timestamp: new Date().toISOString() });
  }
});

// API Routes
app.use('/api/sync', requireApiKey, syncRoutes);
app.use('/api/patients', requireApiKey, patientRoutes);
app.use('/api/invoices', requireApiKey, invoiceRoutes);
app.use('/api/sessions', requireApiKey, sessionRoutes);
app.use('/api/presets', requireApiKey, treatmentPresetRoutes);
app.use('/api/clinical', requireApiKey, clinicalRoutes);
app.use('/api/database', requireApiKey, resetRoutes);

// Centralized error handler (must be after routes)
app.use(errorHandler);

function safeDbTarget(dbUrl: string): string {
  if (!dbUrl) return 'NOT_SET';
  try {
    const parsed = new URL(dbUrl);
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}${parsed.pathname}`;
  } catch {
    return 'INVALID_URL';
  }
}

let httpServer: Server | null = null;

// Start server
async function startServer() {
  // Start server immediately regardless of DB status
  httpServer = app.listen(PORT, () => {
    logger.info('server', `Listening on port ${PORT}`, { env: process.env['NODE_ENV'] || 'development' });
  });

  try {
    // Test Prisma connection in background
    const dbUrl = process.env['DATABASE_URL'] || '';
    logger.info('db', 'Connecting to database', { target: safeDbTarget(dbUrl) });
    await prisma.$connect();
    logger.info('db', 'Database connection established');
  } catch (error) {
    logger.error('db', 'Database connection failed at startup (server still listening)', {
      error: error instanceof Error ? error.message : String(error),
    });
    // We do NOT exit the process, allowing the server to handle requests
    // Requests requiring DB will fail with 500s, which is expected behavior
  }
}

async function shutdown(signal: string) {
  logger.info('server', `Received ${signal}, shutting down`);

  const forceTimer = setTimeout(() => {
    logger.error('server', 'Forced shutdown after timeout');
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  try {
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    }
    await closeDatabase();
  } catch (err) {
    logger.error('server', 'Error during shutdown', {
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    clearTimeout(forceTimer);
    process.exit(0);
  }
}

// Graceful shutdown
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

startServer();
