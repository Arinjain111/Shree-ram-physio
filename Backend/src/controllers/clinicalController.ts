import { Request, Response } from 'express';
import prisma from '../lib/prisma';
import { ApiError } from '../middleware/errorHandler';
import { logger } from '../utils/logger';

type ClinicalCategory = 'diagnosis' | 'exercise';

function parseCategory(input: unknown): ClinicalCategory {
  return input === 'exercise' ? 'exercise' : 'diagnosis';
}

export const getAllPresets = async (req: Request, res: Response) => {
  const category = parseCategory(req.query.category);
  const page = req.query.page ? parseInt(req.query.page as string, 10) : undefined;
  const pageSize = req.query.pageSize ? parseInt(req.query.pageSize as string, 10) : undefined;
  const hasPagination = page !== undefined && pageSize !== undefined && !Number.isNaN(page) && !Number.isNaN(pageSize);

  const [presets, total] = await Promise.all([
    prisma.clinicalPreset.findMany({
      where: { category },
      orderBy: { frequency: 'desc' },
      ...(hasPagination ? { skip: (page - 1) * pageSize, take: pageSize } : {}),
    }),
    prisma.clinicalPreset.count({ where: { category } }),
  ]);

  res.json({
    success: true,
    presets,
    pagination: hasPagination
      ? { page, pageSize, total, totalPages: Math.ceil(total / pageSize) }
      : undefined,
  });
};

export const getAllShortcuts = async (_req: Request, res: Response) => {
  const shortcuts = await prisma.diagnosisShortcut.findMany({
    orderBy: { shortcut: 'asc' },
  });

  res.json({
    success: true,
    shortcuts,
  });
};

export const syncPresets = async (req: Request, res: Response) => {
  const { presets } = req.body;

  if (!Array.isArray(presets)) {
    throw new ApiError(400, 'presets array is required', { code: 'INVALID_PAYLOAD' });
  }

  const results = { created: 0, updated: 0, failed: 0 };
  if (presets.length === 0) {
    return res.json({ success: true, results });
  }

  // Prefetch existing presets in a single query to classify created vs updated
  const normalized = presets.map((p) => ({
    raw: p,
    name: typeof p?.name === 'string' ? p.name : '',
    category: parseCategory(p?.category),
    frequency: p?.frequency,
  }));

  const existingRows = await prisma.clinicalPreset.findMany({
    where: {
      OR: normalized
        .filter((p) => p.name.length > 0)
        .map((p) => ({ name: p.name, category: p.category })),
    },
    select: { name: true, category: true, frequency: true },
  });

  const existingMap = new Map(existingRows.map((r) => [`${r.category}:${r.name}`, r]));

  const CONCURRENCY = 10;
  for (let i = 0; i < normalized.length; i += CONCURRENCY) {
    const chunk = normalized.slice(i, i + CONCURRENCY);
    const settled = await Promise.allSettled(
      chunk.map(async (item) => {
        if (!item.name) {
          throw new Error('Preset name is required');
        }
        const key = `${item.category}:${item.name}`;
        const existing = existingMap.get(key);

        await prisma.clinicalPreset.upsert({
          where: { name_category: { name: item.name, category: item.category } },
          update: { frequency: item.frequency ?? existing?.frequency ?? 0 },
          create: {
            name: item.name,
            category: item.category,
            frequency: item.frequency ?? 0,
          },
        });

        return existing ? 'updated' : 'created';
      })
    );

    for (let j = 0; j < settled.length; j++) {
      const outcome = settled[j]!;
      if (outcome.status === 'fulfilled') {
        if (outcome.value === 'updated') results.updated++;
        else results.created++;
      } else {
        logger.error('clinical', 'Error syncing clinical preset', {
          preset: chunk[j]?.raw?.name,
          error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
        });
        results.failed++;
      }
    }
  }

  return res.json({ success: true, results });
};

export const incrementFrequency = async (req: Request, res: Response) => {
  const { name, category } = req.body;

  if (!name || typeof name !== 'string') {
    throw new ApiError(400, 'name is required', { code: 'NAME_REQUIRED' });
  }

  const cat = parseCategory(category);

  await prisma.clinicalPreset.upsert({
    where: { name_category: { name, category: cat } },
    update: { frequency: { increment: 1 } },
    create: { name, category: cat, frequency: 1 },
  });

  res.json({ success: true });
};
