import { Request, Response } from 'express';
import prisma from '../lib/prisma';
import { ApiError } from '../middleware/errorHandler';
import { PresetSyncRequestSchema, validateOrThrow, type PresetSyncRequest } from '../schemas/validation.schema';
import { logger } from '../utils/logger';
import { parsePagination } from '../utils/pagination';

// Get all treatment presets
export const getAllPresets = async (req: Request, res: Response) => {
  const pagination = parsePagination(req);

  const [presets, total] = await Promise.all([
    prisma.treatmentPreset.findMany({
      orderBy: { name: 'asc' },
      ...(pagination ? { skip: pagination.skip, take: pagination.take } : {}),
    }),
    prisma.treatmentPreset.count(),
  ]);

  res.json({
    success: true,
    presets,
    pagination: pagination
      ? {
          page: pagination.page,
          pageSize: pagination.pageSize,
          total,
          totalPages: Math.ceil(total / pagination.pageSize),
        }
      : undefined,
  });
};

// Get preset by ID
export const getPresetById = async (req: Request, res: Response) => {
  const { id } = req.params;

  if (!id) {
    throw new ApiError(400, 'Preset ID is required', { code: 'PRESET_ID_REQUIRED' });
  }

  const presetId = parseInt(id, 10);
  if (Number.isNaN(presetId)) {
    throw new ApiError(400, 'Invalid preset ID', { code: 'INVALID_PRESET_ID' });
  }

  const preset = await prisma.treatmentPreset.findUnique({
    where: { id: presetId },
  });

  if (!preset) {
    throw new ApiError(404, 'Preset not found', { code: 'PRESET_NOT_FOUND' });
  }

  res.json({
    success: true,
    preset,
  });
};

// Create new preset
export const createPreset = async (req: Request, res: Response) => {
  const { name, defaultSessions, pricePerSession } = req.body;

  if (!name || defaultSessions === undefined || pricePerSession === undefined) {
    throw new ApiError(400, 'Name, defaultSessions, and pricePerSession are required', { code: 'MISSING_REQUIRED_FIELDS' });
  }

  const sessionsValue = Number(defaultSessions);
  const priceValue = Number(pricePerSession);

  if (!Number.isFinite(sessionsValue) || sessionsValue < 1) {
    throw new ApiError(400, 'Default sessions must be at least 1', { code: 'INVALID_SESSIONS' });
  }

  if (!Number.isFinite(priceValue) || priceValue < 0) {
    throw new ApiError(400, 'Price per session cannot be negative', { code: 'INVALID_PRICE' });
  }

  const preset = await prisma.treatmentPreset.create({
    data: {
      name,
      defaultSessions: sessionsValue,
      pricePerSession: priceValue,
    },
  });

  res.status(201).json({
    success: true,
    preset,
  });
};

// Update preset
export const updatePreset = async (req: Request, res: Response) => {
  const { id } = req.params;
  const { name, defaultSessions, pricePerSession } = req.body;

  if (!id) {
    throw new ApiError(400, 'Preset ID is required', { code: 'PRESET_ID_REQUIRED' });
  }

  const presetId = parseInt(id, 10);
  if (Number.isNaN(presetId)) {
    throw new ApiError(400, 'Invalid preset ID', { code: 'INVALID_PRESET_ID' });
  }

  // Check if preset exists
  const existingPreset = await prisma.treatmentPreset.findUnique({
    where: { id: presetId },
  });

  if (!existingPreset) {
    throw new ApiError(404, 'Preset not found', { code: 'PRESET_NOT_FOUND' });
  }

  const updateData: any = {};
  if (name !== undefined) updateData.name = name;

  if (defaultSessions !== undefined) {
    const sessionsValue = Number(defaultSessions);
    if (!Number.isFinite(sessionsValue) || sessionsValue < 1) {
      throw new ApiError(400, 'Default sessions must be at least 1', { code: 'INVALID_SESSIONS' });
    }
    updateData.defaultSessions = sessionsValue;
  }

  if (pricePerSession !== undefined) {
    const priceValue = Number(pricePerSession);
    if (!Number.isFinite(priceValue) || priceValue < 0) {
      throw new ApiError(400, 'Price per session cannot be negative', { code: 'INVALID_PRICE' });
    }
    updateData.pricePerSession = priceValue;
  }

  const preset = await prisma.treatmentPreset.update({
    where: { id: presetId },
    data: updateData,
  });

  res.json({
    success: true,
    preset,
  });
};

// Delete preset
export const deletePreset = async (req: Request, res: Response) => {
  const { id } = req.params;

  if (!id) {
    throw new ApiError(400, 'Preset ID is required', { code: 'PRESET_ID_REQUIRED' });
  }

  const presetId = parseInt(id, 10);
  if (Number.isNaN(presetId)) {
    throw new ApiError(400, 'Invalid preset ID');
  }

  try {
    await prisma.treatmentPreset.delete({
      where: { id: presetId },
    });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === 'P2025') {
      throw new ApiError(404, 'Preset not found', { code: 'PRESET_NOT_FOUND' });
    }
    throw e;
  }

  res.json({
    success: true,
    message: 'Preset deleted successfully',
  });
};

// Bulk sync presets (for initial sync from client and upserts)
export const syncPresets = async (req: Request, res: Response) => {
  const { presets } = validateOrThrow<PresetSyncRequest>(PresetSyncRequestSchema, req.body);

  const results = {
    created: 0,
    updated: 0,
    failed: 0,
  };

  if (presets.length === 0) {
    return res.json({ success: true, results });
  }

  const names = [...new Set(presets.map((p) => p.name))];
  const existingRows = await prisma.treatmentPreset.findMany({
    where: { name: { in: names } },
    select: { id: true, name: true },
  });
  const existingByName = new Map(existingRows.map((r) => [r.name, r.id]));

  const CONCURRENCY = 10;
  for (let i = 0; i < presets.length; i += CONCURRENCY) {
    const chunk = presets.slice(i, i + CONCURRENCY);
    const settled = await Promise.allSettled(
      chunk.map(async (preset) => {
        const existingId = existingByName.get(preset.name);
        if (existingId !== undefined) {
          await prisma.treatmentPreset.update({
            where: { id: existingId },
            data: {
              defaultSessions: preset.defaultSessions,
              pricePerSession: preset.pricePerSession,
            },
          });
          return 'updated' as const;
        }
        await prisma.treatmentPreset.create({
          data: {
            name: preset.name,
            defaultSessions: preset.defaultSessions,
            pricePerSession: preset.pricePerSession,
          },
        });
        return 'created' as const;
      })
    );

    for (let j = 0; j < settled.length; j++) {
      const outcome = settled[j]!;
      if (outcome.status === 'fulfilled') {
        if (outcome.value === 'updated') results.updated++;
        else results.created++;
      } else {
        logger.error('presets', 'Error syncing preset', {
          preset: chunk[j]?.name,
          error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
        });
        results.failed++;
      }
    }
  }

  return res.json({
    success: true,
    results,
  });
};
