import { ipcMain } from 'electron';
import axios from '../services/http';
import { getPrismaClient } from '../database/prisma';
import { getBackendUrl } from '../config/backend';
import { logger as log } from '../utils/logger';
import { clearCache } from '../utils/readCache';
import {
  TreatmentSessionUpdateSchema,
  HolidayLeaveSchema,
  validateData,
} from '../../src/schemas/validation.schema';

/**
 * Validate an IPC handler numeric sessionId/treatmentId argument. Returns
 * an integer when valid, otherwise an error tuple for the catch caller
 * to surface. (v2.6.0 audit E11: handlers previously used TS-only args
 * and silently let `parseInt('nan')` or `Infinity` reach Prisma, which
 * threw either an unhelpful "Invalid `prisma.treatmentSession.findUnique`
 * invocation" mapping error or, worse, returned null silently.)
 */
function assertId(value: unknown, label = 'id'): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid ${label}: ${String(value)}`);
  }
  return n;
}

/**
 * Redact a thrown value down to its `.message` (or String fallback) so
 * the renderer-side IPC layer never receives a raw Prisma stack trace.
 * Prisma's known/unknown request errors carry the full query-engine
 * stack and SQL fragment on their `toString()`, which would leak into
 * any UI toast that surfaces `{ success: false, error }`. (v2.6.0 audit
 * E3: previously every handler did `return { success: false, error:
 * String(error) }`, which on Prisma errors expanded to the entire
 * stack and rendered like a debug dump.)
 */
function redactError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Helper: bump a parent treatment to PENDING + lastSyncAt:null so the next
 * sync run re-pushes it (otherwise only child sessions upload and the cloud
 * can't see the parent changed). Mirrors the same invariant invoices follow.
 */
async function bumpTreatmentToPending(prisma: any, treatmentId: number) {
  await prisma.treatment.update({
    where: { id: treatmentId },
    data: { syncStatus: 'PENDING', lastSyncAt: null }
  });
}

/**
 * Helper: normalize (attended, cancelled, noShow, isHoliday) into a mutually
 * exclusive state. The modal UI already enforces this on writes, but a
 * stale row from cloud sync or a 3rd-party caller could otherwise leave the
 * row in two states at once, which downstream summary logic and the panel
 * badges would silently miscategorize.
 *
 * The contract: a row is in exactly one of {pending, attended, cancelled,
 * noShow, holiday}. A holiday placeholder is treated as a state in its
 * own right — when isHoliday is 1 (or being set to 1), the other three
 * flags are forced to 0 so the classifier at `TreatmentSessionPanel.tsx`
 * has a single source of truth. (Holiday rows do keep `cancelled=1` on
 * disk for legacy reasons — see `add-holiday-leave` — but the normalizer
 * here is only invoked when one of the four flags is actually changing,
 * so it does not blindly rewrite `cancelled` on an existing holiday.)
 */
function normalizeSessionFlags(flags: { attended?: number; cancelled?: number; noShow?: number; isHoliday?: number }) {
  const attended = Number(flags.attended ?? 0) ? 1 : 0;
  const cancelled = Number(flags.cancelled ?? 0) ? 1 : 0;
  const noShow = Number(flags.noShow ?? 0) ? 1 : 0;
  const isHoliday = Number(flags.isHoliday ?? 0) ? 1 : 0;
  // Holidays win first: a holiday row should never carry attended/noShow
  // (and `cancelled` is left to the existing value, since holidays set
  // cancelled=1 as a storage legacy). When a caller is actively clearing
  // isHoliday (passing isHoliday: 0 explicitly), the branch below only
  // fires when there is a competing attended/cancelled/noShow transition.
  if (isHoliday) return { attended: 0, cancelled: 0, noShow: 0, isHoliday: 1 };
  // Only one of (attended, cancelled, noShow) can be 1 at a time. Priority
  // when multiple are set: attended > cancelled > noShow. This matches the
  // common-sense reading "we logged attendance, ignore stale flags."
  if (attended) return { attended: 1, cancelled: 0, noShow: 0, isHoliday: 0 };
  if (cancelled) return { attended: 0, cancelled: 1, noShow: 0, isHoliday: 0 };
  if (noShow) return { attended: 0, cancelled: 0, noShow: 1, isHoliday: 0 };
  return { attended: 0, cancelled: 0, noShow: 0, isHoliday: 0 };
}

/** Shape used by every "return updated session list" handler below. */
function serializeSession(s: any) {
  return {
    id: s.id,
    treatmentId: s.treatmentId,
    sessionNumber: s.sessionNumber,
    date: s.date ? s.date.toISOString().split('T')[0] : null,
    attended: s.attended,
    painBefore: s.painBefore,
    painAfter: s.painAfter,
    notes: s.notes,
    exercisesPerformed: s.exercisesPerformed,
    progress: s.progress,
    cancelled: s.cancelled,
    noShow: s.noShow ?? 0,
    isHoliday: s.isHoliday ?? 0,
    rescheduledDate: s.rescheduledDate ? s.rescheduledDate.toISOString().split('T')[0] : null,
    syncStatus: s.syncStatus,
    cloudId: s.cloudId,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString()
  };
}

/**
 * Automatically backfills session rows for any historical treatments across
 * all patients and past invoices that have `sessions > 0` but no session rows yet.
 */
let isBackfillRunning = false;
async function backfillMissingTreatmentSessions(prisma: any) {
  if (!prisma || isBackfillRunning) return;
  isBackfillRunning = true;
  try {
    const treatmentsWithoutSessions = await prisma.treatment.findMany({
      where: {
        sessions: { gt: 0 },
        treatmentSessions: { none: {} },
        // Only backfill active treatments (endDate in the future or within the last 7 days)
        OR: [
          { endDate: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } },
          { createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } }
        ]
      },
      include: {
        invoice: true
      }
    });

    if (treatmentsWithoutSessions.length === 0) {
      isBackfillRunning = false;
      return;
    }

    log.info('sessions', `Auto-backfilling sessions for ${treatmentsWithoutSessions.length} historical treatments...`);

    for (const treatment of treatmentsWithoutSessions) {
      const start = treatment.startDate 
        ? new Date(treatment.startDate) 
        : treatment.invoice?.date 
        ? new Date(treatment.invoice.date) 
        : treatment.createdAt 
        ? new Date(treatment.createdAt) 
        : new Date();
      
      const end = treatment.endDate 
        ? new Date(treatment.endDate) 
        : start;
      
      const spanDays = Math.max(0, Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)));
      const stepDays = treatment.sessions > 1 && spanDays > 0
        ? Math.floor(spanDays / (treatment.sessions - 1))
        : 1;

      for (let i = 0; i < treatment.sessions; i++) {
        const slotDate = new Date(start);
        slotDate.setDate(slotDate.getDate() + (spanDays > 0 ? stepDays * i : i));
        await prisma.treatmentSession.create({
          data: {
            treatmentId: treatment.id,
            sessionNumber: i + 1,
            date: slotDate,
            attended: 0,
            painBefore: null,
            painAfter: null,
            notes: '',
            exercisesPerformed: '',
            cancelled: 0,
            noShow: 0,
            isHoliday: 0,
            syncStatus: 'PENDING',
            lastSyncAt: null
          }
        });
      }
      await bumpTreatmentToPending(prisma, treatment.id);
    }
    log.info('sessions', `Successfully backfilled ${treatmentsWithoutSessions.length} historical treatments`);
  } catch (error) {
    log.error('sessions', 'Failed to backfill historical treatment sessions', { error: error instanceof Error ? error.message : String(error) });
  } finally {
    isBackfillRunning = false;
  }
}

export function registerSessionHandlers() {
  // Helper that re-resolves the prisma client on every IPC call.
  //
  // Caching the client once at handler-registration time (the audit's
  // E2 finding) meant that after Settings → "Reset local database"
  // called `disconnectPrisma()` (which sets the singleton to null and
  // closes the underlying better-sqlite3 handle), every subsequent
  // session IPC hit a "PrismaClient is closed" error. The `if (!prisma)`
  // guard only protected against `null`, never against a closed-client
  // rejection deep inside a query.
  //
  // Re-resolving via `getPrismaClient()` each time lets the singleton
  // initializer spin up a fresh client + adapter pair when needed, so
  // a post-reset IPC simply re-initialises instead of failing.
  const getPrisma = () => {
    const p = getPrismaClient();
    if (!p) throw new Error('Prisma not initialized');
    return p;
  };

  // Run backfill on startup in background. The function has its own
  // internal try/catch that already logs via log.error, but we keep an
  // outer catch for defence-in-depth (e.g. if the prisma client throws
  // synchronously before the inner try/catch can engage).
  const bootPrisma = getPrismaClient();
  if (bootPrisma) {
    backfillMissingTreatmentSessions(bootPrisma).catch((err) => {
      log.error('sessions', 'Background backfill promise rejected', { error: err instanceof Error ? err.message : String(err) });
    });
  }

  ipcMain.handle('update-treatment-session', async (_event, sessionId: number, data: {
    attended?: number;
    painBefore?: number | null;
    painAfter?: number | null;
    notes?: string;
    exercisesPerformed?: string;
    progress?: string | null;
    cancelled?: number;
    noShow?: number;
    isHoliday?: number;
    rescheduledDate?: string | null;
    date?: string | null;
  }) => {
    try {
      const prisma = getPrisma();
      const safeSessionId = assertId(sessionId, 'sessionId');
      // Validate `data` against the project's Zod schema. Rejects
      // out-of-range painBefore/painAfter, malformed `notes` /
      // `exercisesPerformed` length, invalid `progress` enum, and bad
      // date-string shapes (e.g. passing "2026-13-99") before they
      // reach Prisma and throw an opaque mapping error.
      // (v2.6.0 audit E11.)
      const parsed = validateData(TreatmentSessionUpdateSchema, data);
      if (!parsed.success) {
        log.warn('sessions', 'update-treatment-session rejected invalid input', { errors: parsed.errors });
        return { success: false, error: `Invalid input: ${parsed.errors.join('; ')}` };
      }
      data = parsed.data;
      sessionId = safeSessionId;

      const updateData: any = { syncStatus: 'PENDING', lastSyncAt: null };

      // Normalize attended/cancelled/noShow/isHoliday so the quad is
      // mutually exclusive. isHoliday is read from disk if the caller
      // isn't actively modifying it — this prevents a cloud-synced or
      // 3rd-party mutation from leaving the row in a state where
      // attended=1 AND isHoliday=1 (which silently shadows the holiday
      // status in downstream classifiers).
      if (data.attended !== undefined || data.cancelled !== undefined || data.noShow !== undefined || data.isHoliday !== undefined) {
        const existing = await prisma.treatmentSession.findUnique({
          where: { id: sessionId },
          select: { attended: true, cancelled: true, noShow: true, isHoliday: true }
        });
        const merged = normalizeSessionFlags({
          attended: data.attended !== undefined ? data.attended : existing?.attended,
          cancelled: data.cancelled !== undefined ? data.cancelled : existing?.cancelled,
          noShow: data.noShow !== undefined ? data.noShow : existing?.noShow,
          isHoliday: data.isHoliday !== undefined ? data.isHoliday : existing?.isHoliday
        });
        updateData.attended = merged.attended;
        updateData.cancelled = merged.cancelled;
        updateData.noShow = merged.noShow;
        // Only write isHoliday back when the caller is actively changing
        // it — otherwise the normalizer's "isHoliday: 0" result would
        // silently un-flag a holiday row that the caller only meant to
        // patch attended/pain on.
        if (data.isHoliday !== undefined) {
          updateData.isHoliday = merged.isHoliday;
        }
      }

      if (data.painBefore !== undefined) updateData.painBefore = data.painBefore;
      if (data.painAfter !== undefined) updateData.painAfter = data.painAfter;
      if (data.notes !== undefined) updateData.notes = data.notes;
      if (data.exercisesPerformed !== undefined) updateData.exercisesPerformed = data.exercisesPerformed;
      if (data.progress !== undefined) updateData.progress = data.progress;
      if (data.rescheduledDate !== undefined) {
        updateData.rescheduledDate = data.rescheduledDate ? new Date(data.rescheduledDate) : null;
      }
      if (data.date !== undefined) {
        updateData.date = data.date ? new Date(data.date) : null;
      }

      const session = await prisma.treatmentSession.update({
        where: { id: sessionId },
        data: updateData
      });

      await bumpTreatmentToPending(prisma, session.treatmentId);

      clearCache('invoices');
      return { success: true };
    } catch (error) {
      log.error('sessions', 'Failed to update treatment session', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  ipcMain.handle('get-pain-trend', async (_event, treatmentId: number) => {
    try {
      const prisma = getPrisma();

      const sessions = await prisma.treatmentSession.findMany({
        where: {
          treatmentId,
          attended: 1,
          cancelled: 0,
          noShow: 0,
          isHoliday: 0,
          painBefore: { not: null },
          painAfter: { not: null }
        },
        orderBy: { sessionNumber: 'asc' }
      });

      return {
        success: true,
        trend: sessions.map(s => ({
          sessionNumber: s.sessionNumber,
          date: s.date ? s.date.toISOString().split('T')[0] : null,
          painBefore: s.painBefore!,
          painAfter: s.painAfter!,
          painDelta: (s.painBefore ?? 0) - (s.painAfter ?? 0)
        }))
      };
    } catch (error) {
      log.error('sessions', 'Failed to fetch pain trend', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  ipcMain.handle('get-patient-sessions-summary', async (_event, patientId: number) => {
    try {
      const prisma = getPrisma();

      const invoices = await prisma.invoice.findMany({
        where: { patientId },
include: {
            treatments: {
              include: {
                treatmentSessions: {
                  orderBy: [{ isHoliday: 'asc' }, { sessionNumber: 'asc' }]
                }
              }
            }
          },
        orderBy: { createdAt: 'desc' }
      });

      const allSessions: any[] = [];
      for (const inv of invoices) {
        for (const treatment of inv.treatments) {
          // Self-heal removed (v2.6.0 audit E7): opening the patient
          // detail pane used to silently INSERT session rows + bump
          // the parent to PENDING if `treatment.treatmentSessions`
          // was empty. This is now handled exclusively by the boot-
          // time `backfillMissingTreatmentSessions` run in
          // `registerSessionHandlers`, which performs the same
          // auto-create across the treatment's [startDate, endDate]
          // span and bumps the parent there. Pulling it out of the
          // read path keeps this handler pure and removes the
          // "open the patient → PENDING flips" surprise that made
          // tracing sync spurious-activity hard.
          const attended = treatment.treatmentSessions.filter((s: any) => s.attended === 1).length;
          const cancelled = treatment.treatmentSessions.filter((s: any) => s.cancelled === 1).length;
          const noShow = treatment.treatmentSessions.filter((s: any) => s.noShow === 1).length;
          const holiday = treatment.treatmentSessions.filter((s: any) => s.isHoliday === 1).length;
          const pending = treatment.treatmentSessions.filter(
            (s: any) => s.attended === 0 && s.cancelled === 0 && s.noShow === 0
          ).length;
          allSessions.push({
            treatmentId: treatment.id,
            treatmentName: treatment.name,
            invoiceNumber: inv.invoiceNumber,
            totalSessions: treatment.sessions,
            attendedCount: attended,
            cancelledCount: cancelled,
            noShowCount: noShow,
            holidayCount: holiday,
            pendingCount: pending,
            startDate: treatment.startDate ? treatment.startDate.toISOString().split('T')[0] : null,
            endDate: treatment.endDate ? treatment.endDate.toISOString().split('T')[0] : null,
            sessions: treatment.treatmentSessions.map(serializeSession)
          });
        }
      }

      return { success: true, treatments: allSessions };
    } catch (error) {
      log.error('sessions', 'Failed to fetch patient sessions summary', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  ipcMain.handle('add-holiday-leave', async (_event, data: { treatmentId: number; date: string; type: string; notes?: string }) => {
    try {
      const prisma = getPrisma();
      const parsed = validateData(HolidayLeaveSchema, data);
      if (!parsed.success) {
        log.warn('sessions', 'add-holiday-leave rejected invalid input', { errors: parsed.errors });
        return { success: false, error: `Invalid input: ${parsed.errors.join('; ')}` };
      }
      data = parsed.data;

      const treatment = await prisma.treatment.findUnique({
        where: { id: data.treatmentId },
        include: { treatmentSessions: { orderBy: { sessionNumber: 'desc' } } }
      });
      if (!treatment) return { success: false, error: 'Treatment not found' };

      // === Holidays no longer consume a real sessionNumber slot ===
      //
      // Holidays + real sessions used to share the same sessionNumber space,
      // which caused cloud sync's dedup-by-(treatmentId, sessionNumber) to
      // rebind an unrelated holiday to a real session and silently overwrite
      // the latter's attendance data. Now: holidays use sessionNumber = -1
      // (sentinel), and the UI sorts them by date alone via the `isHoliday`
      // flag. Real session slots keep their own numbering untouched.
      // Local schema enforces the exclusion via an index on `isHoliday`; the
      // cloud-side dedup is keyed on `(treatmentId, sessionNumber)`, and -1
      // is reserved by convention for holidays.
      //
      // Both the session-INSERT and the parent-treatment PENDING-bump are
      // wrapped in a `$transaction`. Before this fix, if the bump threw
      // after the create succeeded, the catch would return `{ success: false }`
      // to the renderer even though the row was already persisted — the user
      // would retry and end up with a duplicate holiday row. The transaction
      // rolls back the INSERT if the bump fails, so a retry is idempotent.
      const session = await prisma.$transaction(async (tx) => {
        const created = await tx.treatmentSession.create({
          data: {
            treatmentId: data.treatmentId,
            sessionNumber: -1,
            date: new Date(data.date),
            attended: 0,
            noShow: 0,
            isHoliday: 1,
            notes: `[${data.type.toUpperCase()}]${data.notes ? ' ' + data.notes : ''}`,
            syncStatus: 'PENDING',
            lastSyncAt: null
          }
        });

        await tx.treatment.update({
          where: { id: data.treatmentId },
          data: { syncStatus: 'PENDING', lastSyncAt: null }
        });

        return created;
      });

      return { success: true, sessionId: session.id };
    } catch (error) {
      log.error('sessions', 'Failed to add holiday/leave', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  ipcMain.handle('delete-treatment-session', async (_event, sessionId: number, target: 'local' | 'cloud' | 'both' = 'local') => {
    try {
      const prisma = getPrisma();
      const safeSessionId = assertId(sessionId, 'sessionId');
      sessionId = safeSessionId;

      // Mirror the delete-invoice pattern: support local-only, cloud-only, or
      // both. Local-only deletes used to silently orphan the cloud copy which
      // then re-appeared on the next sync — we now give the caller a way to
      // specify intent explicitly.
      const result = { local: false, cloud: false, errors: [] as string[] };
      const session = await prisma.treatmentSession.findUnique({ where: { id: sessionId } });
      if (!session) return { success: false, error: 'Session not found' };

      const backendUrl = getBackendUrl();

      if (target === 'cloud' || target === 'both') {
        try {
          if (session.cloudId) {
            await axios.delete(`${backendUrl}/api/sessions/${session.cloudId}`);
            result.cloud = true;
            // Bump the parent on a successful cloud-only delete too.
            // Without this, the parent treatment's `lastSyncAt` is stale
            // and the next sync run sees the (now orphaned) local row as
            // up-to-date, so it never re-evaluates the parent. Bumping
            // PENDING forces the next sync to reconcile the parent +
            // remaining sessions together — including the fact that the
            // cloud row is now gone. (v2.6.0 audit E5.)
            if (target === 'cloud') {
              await bumpTreatmentToPending(prisma, session.treatmentId);
            }
          } else {
            throw new Error('Session not synced to cloud (no Cloud ID)');
          }
        } catch (e: any) {
          const status = e?.response?.status;
          const msg = e?.response?.data?.message || e?.response?.data?.error || e?.message || 'Cloud delete failed';
          // HTTP 404 means the cloud row is already gone — treat as
          // idempotent success so the local delete (for target='both')
          // is allowed to proceed instead of being blocked by the
          // "cloud delete failed" guard below.
          if (status === 404) {
            log.info('sessions', 'Cloud row already deleted (404) — treating as success', { sessionId: session.id, cloudId: session.cloudId });
            result.cloud = true;
          } else {
            log.error('sessions', 'Cloud delete failed', { error: msg, status, sessionId: session.id });
            result.errors.push(`Cloud${status ? ` (${status})` : ''}: ${msg}`);
          }
        }
      }

      if (target === 'local' || target === 'both') {
        try {
          if (target === 'both' && !result.cloud) {
            throw new Error('Skipped local delete because cloud delete failed');
          }
          await prisma.treatmentSession.delete({ where: { id: sessionId } });
          await bumpTreatmentToPending(prisma, session.treatmentId);
          result.local = true;
        } catch (e: any) {
          log.error('sessions', 'Local delete failed', { error: e?.message ?? String(e), sessionId: session.id });
          result.errors.push(`Local: ${e.message}`);
        }
      }

      const success = target === 'local'
        ? result.local
        : target === 'cloud'
          ? result.cloud
          : (result.local && result.cloud);

      clearCache('invoices');
      return { success, ...result, error: result.errors.length ? result.errors.join(' | ') : undefined };
    } catch (error) {
      log.error('sessions', 'Failed to delete treatment session', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  ipcMain.handle('reset-treatment-session', async (_event, sessionId: number) => {
    try {
      const prisma = getPrisma();
      const safeSessionId = assertId(sessionId, 'sessionId');
      sessionId = safeSessionId;

      const session = await prisma.treatmentSession.findUnique({ where: { id: sessionId } });
      if (!session) return { success: false, error: 'Session not found' };

      await prisma.treatmentSession.update({
        where: { id: sessionId },
        data: {
          attended: 0,
          cancelled: 0,
          noShow: 0,
          painBefore: null,
          painAfter: null,
          exercisesPerformed: '',
          notes: '',
          progress: null,
          rescheduledDate: null,
          syncStatus: 'PENDING',
          lastSyncAt: null,
        }
      });

      await bumpTreatmentToPending(prisma, session.treatmentId);

      clearCache('invoices');
      return { success: true };
    } catch (error) {
      log.error('sessions', 'Failed to reset treatment session', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  ipcMain.handle('mark-session-attended', async (_event, sessionId: number, painBefore: number | null, painAfter: number | null) => {
    try {
      const prisma = getPrisma();
      const safeSessionId = assertId(sessionId, 'sessionId');
      sessionId = safeSessionId;

      const session = await prisma.treatmentSession.findUnique({ where: { id: sessionId } });
      if (!session) return { success: false, error: 'Session not found' };

      // Holiday/leave rows (isHoliday=1) are sentinel placeholders for
      // blocked-out days, not real session slots the user "marks attended".
      // Reject the mutation to keep the row in a consistent holiday state
      // — otherwise the renderer ends up with attended=1 AND isHoliday=1
      // and the chip classifier silently shadowing the holiday status.
      if (session.isHoliday === 1) {
        return { success: false, error: 'Cannot mark a holiday/leave row as attended' };
      }

      await prisma.treatmentSession.update({
        where: { id: sessionId },
        data: {
          attended: 1,
          cancelled: 0,
          noShow: 0,
          painBefore: painBefore ?? null,
          painAfter: painAfter ?? null,
          date: session.date ?? new Date(),
          rescheduledDate: null,
          syncStatus: 'PENDING',
          lastSyncAt: null,
        }
      });

      await bumpTreatmentToPending(prisma, session.treatmentId);

      clearCache('invoices');
      return { success: true };
    } catch (error) {
      log.error('sessions', 'Failed to mark session attended', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  // === New: mark-session-no-show ===
  //
  // A "no-show" is clinically distinct from "cancelled": cancelled means
  // someone called it off before the appointment; no-show means the patient
  // was expected but did not arrive. Both are tracked separately because
  // the no-show rate is a key metric for clinic operations (whereas
  // cancellations are often clinic-initiated for holidays/leaves).
  ipcMain.handle('mark-session-no-show', async (_event, sessionId: number) => {
    try {
      const prisma = getPrisma();
      const safeSessionId = assertId(sessionId, 'sessionId');
      sessionId = safeSessionId;

      const session = await prisma.treatmentSession.findUnique({ where: { id: sessionId } });
      if (!session) return { success: false, error: 'Session not found' };

      // Reject no-show on holiday rows for the same reason attended is
      // rejected — a no-show would set cancelled=0 and shadow the
      // isHoliday=1 flag in downstream classifiers.
      if (session.isHoliday === 1) {
        return { success: false, error: 'Cannot mark a holiday/leave row as no-show' };
      }

      await prisma.treatmentSession.update({
        where: { id: sessionId },
        data: {
          attended: 0,
          cancelled: 0,
          noShow: 1,
          date: session.date ?? new Date(),
          syncStatus: 'PENDING',
          lastSyncAt: null,
        }
      });

      await bumpTreatmentToPending(prisma, session.treatmentId);

      clearCache('invoices');
      return { success: true };
    } catch (error) {
      log.error('sessions', 'Failed to mark session no-show', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  // === New: get-today-sessions / get-upcoming-sessions / get-overdue-sessions ===
  //
  // These power the new /today dashboard. All three query across every
  // patient to surface what a therapist needs to see at-a-glance.
  const SESSION_SUMMARY_SELECT = {
    id: true,
    sessionNumber: true,
    date: true,
    attended: true,
    cancelled: true,
    noShow: true,
    isHoliday: true,
    painBefore: true,
    painAfter: true,
    notes: true,
    progress: true,
    syncStatus: true,
    cloudId: true,
    treatment: {
      select: {
        id: true,
        name: true,
        sessions: true,
        startDate: true,
        endDate: true,
        invoice: {
          select: {
            id: true,
            invoiceNumber: true,
            patient: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                uhid: true,
                phone: true,
                gender: true,
                age: true
              }
            }
          }
        }
      }
    }
  } as const;

  function hydrateSession(s: any) {
    const patient = s.treatment?.invoice?.patient;
    return {
      id: s.id,
      sessionNumber: s.sessionNumber,
      date: s.date ? s.date.toISOString().split('T')[0] : null,
      attended: s.attended,
      cancelled: s.cancelled,
      noShow: s.noShow,
      isHoliday: s.isHoliday,
      painBefore: s.painBefore,
      painAfter: s.painAfter,
      notes: s.notes,
      progress: s.progress,
      syncStatus: s.syncStatus,
      cloudId: s.cloudId,
      treatmentId: s.treatment?.id,
      treatmentName: s.treatment?.name,
      totalSessions: s.treatment?.sessions,
      invoiceNumber: s.treatment?.invoice?.invoiceNumber,
      patientId: patient?.id,
      patientName: patient ? `${patient.firstName} ${patient.lastName}` : null,
      patientUhid: patient?.uhid,
      patientPhone: patient?.phone,
      patientGender: patient?.gender,
      patientAge: patient?.age
    };
  }

  ipcMain.handle('get-today-sessions', async () => {
    try {
      const prisma = getPrisma();
      const today = new Date().toISOString().split('T')[0];
      const sessions = await prisma.treatmentSession.findMany({
        where: { date: { gte: new Date(today), lt: new Date(today + 'T23:59:59.999Z') } },
        select: SESSION_SUMMARY_SELECT,
        orderBy: [{ isHoliday: 'asc' }, { sessionNumber: 'asc' }]
      });
      return { success: true, sessions: sessions.map(hydrateSession) };
    } catch (error) {
      log.error('sessions', 'Failed to fetch today sessions', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  ipcMain.handle('get-upcoming-sessions', async (_event, daysAhead: number = 7) => {
    try {
      const prisma = getPrisma();
      const today = new Date().toISOString().split('T')[0];
      const end = new Date();
      end.setDate(end.getDate() + Number(daysAhead));
      const endStr = end.toISOString().split('T')[0];
      const sessions = await prisma.treatmentSession.findMany({
        where: {
          date: { gte: new Date(today + 'T00:00:00.000Z'), lte: new Date(endStr + 'T23:59:59.999Z') },
          attended: 0,
          cancelled: 0,
          noShow: 0,
          isHoliday: 0
        },
        select: SESSION_SUMMARY_SELECT,
        orderBy: { date: 'asc' }
      });
      return { success: true, sessions: sessions.map(hydrateSession) };
    } catch (error) {
      log.error('sessions', 'Failed to fetch upcoming sessions', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  ipcMain.handle('get-overdue-sessions', async () => {
    try {
      const prisma = getPrisma();
      const today = new Date().toISOString().split('T')[0];
      const sessions = await prisma.treatmentSession.findMany({
        where: {
          date: { lt: new Date(today) },
          attended: 0,
          cancelled: 0,
          noShow: 0,
          isHoliday: 0
        },
        select: SESSION_SUMMARY_SELECT,
        orderBy: { date: 'asc' }
      });
      return { success: true, sessions: sessions.map(hydrateSession) };
    } catch (error) {
      log.error('sessions', 'Failed to fetch overdue sessions', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  // === get-session-stats ===
  // Returns aggregate unique patient-visit counts for the Today dashboard cards.
  ipcMain.handle('get-session-stats', async () => {
    try {
      const prisma = getPrisma();
      const today = new Date().toISOString().split('T')[0];
      const horizonEnd = new Date(today + 'T23:59:59.999Z');
      horizonEnd.setUTCDate(horizonEnd.getUTCDate() + 14);

      const [todaySessions, overdueSessions, upcomingSessions, allSessions] = await prisma.$transaction([
        prisma.treatmentSession.findMany({
          where: { date: { gte: new Date(today + 'T00:00:00.000Z'), lte: new Date(today + 'T23:59:59.999Z') } },
          select: {
            date: true,
            attended: true,
            cancelled: true,
            noShow: true,
            isHoliday: true,
            treatment: { select: { invoice: { select: { patientId: true } } } }
          }
        }),
        prisma.treatmentSession.findMany({
          where: { date: { lt: new Date(today) }, attended: 0, cancelled: 0, noShow: 0, isHoliday: 0 },
          select: {
            date: true,
            treatment: { select: { invoice: { select: { patientId: true } } } }
          }
        }),
        prisma.treatmentSession.findMany({
          where: {
            date: { gte: new Date(today + 'T00:00:00.000Z'), lte: horizonEnd },
            attended: 0,
            cancelled: 0,
            noShow: 0,
            isHoliday: 0
          },
          select: {
            date: true,
            treatment: { select: { invoice: { select: { patientId: true } } } }
          }
        }),
        prisma.treatmentSession.findMany({
          where: { isHoliday: 0, date: { not: null } },
          select: {
            date: true,
            attended: true,
            noShow: true,
            treatment: { select: { invoice: { select: { patientId: true } } } }
          }
        })
      ]);

      // Unique patient count scheduled for today
      const todayPatientIds = new Set(todaySessions.map(s => s.treatment?.invoice?.patientId).filter(Boolean));
      const todayCount = todayPatientIds.size;
      const todayTreatmentsCount = todaySessions.length;

      // Unique patient visits overdue (patientId + date)
      const overdueVisitKeys = new Set(
        overdueSessions.map(s => `${s.treatment?.invoice?.patientId}_${s.date ? s.date.toISOString().split('T')[0] : ''}`)
      );
      const overdueCount = overdueVisitKeys.size;

      // Unique patient visits upcoming (patientId + date)
      const upcomingVisitKeys = new Set(
        upcomingSessions.map(s => `${s.treatment?.invoice?.patientId}_${s.date ? s.date.toISOString().split('T')[0] : ''}`)
      );
      const upcomingCount = upcomingVisitKeys.size;

      // Calculate historical patient-visit attendance rate
      const visitsMap = new Map<string, { attended: boolean; noShow: boolean }>();
      for (const s of allSessions) {
        const pId = s.treatment?.invoice?.patientId;
        const dStr = s.date ? s.date.toISOString().split('T')[0] : null;
        if (!pId || !dStr) continue;
        const key = `${pId}_${dStr}`;
        const v = visitsMap.get(key) || { attended: false, noShow: false };
        if (s.attended === 1) v.attended = true;
        if (s.noShow === 1) v.noShow = true;
        visitsMap.set(key, v);
      }

      const totalVisits = visitsMap.size;
      let attendedVisits = 0;
      let noShowVisits = 0;
      for (const v of visitsMap.values()) {
        if (v.attended) attendedVisits++;
        else if (v.noShow) noShowVisits++;
      }

      const completionRate = totalVisits > 0 ? Number(((attendedVisits / totalVisits) * 100).toFixed(1)) : 0;
      const noShowRate = (attendedVisits + noShowVisits) > 0
        ? Number(((noShowVisits / (attendedVisits + noShowVisits)) * 100).toFixed(1))
        : 0;

      return {
        success: true,
        stats: {
          today: todayCount,
          todayTreatments: todayTreatmentsCount,
          overdue: overdueCount,
          upcoming: upcomingCount,
          noShow: noShowVisits,
          attended: attendedVisits,
          total: totalVisits,
          completionRate,
          noShowRate
        }
      };
    } catch (error) {
      log.error('sessions', 'Failed to fetch session stats', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  // === Mark all scheduled treatments for a patient on a specific date as attended ===
  ipcMain.handle('mark-patient-date-attended', async (_event, patientId: number, dateStr: string, painBefore?: number | null, painAfter?: number | null) => {
    try {
      const prisma = getPrisma();
      const safePatientId = assertId(patientId, 'patientId');
      patientId = safePatientId;
      if (!dateStr) throw new Error('Date is required');

      const startDate = new Date(dateStr + 'T00:00:00.000Z');
      const endDate = new Date(dateStr + 'T23:59:59.999Z');

      const sessions = await prisma.treatmentSession.findMany({
        where: {
          date: { gte: startDate, lte: endDate },
          isHoliday: 0,
          treatment: {
            invoice: {
              patientId
            }
          }
        }
      });

      if (sessions.length === 0) {
        return { success: false, error: 'No scheduled treatment sessions found for this patient on this date' };
      }

      const sessionIds = sessions.map(s => s.id);
      const treatmentIds = Array.from(new Set(sessions.map(s => s.treatmentId)));

      await prisma.$transaction(async (tx) => {
        await tx.treatmentSession.updateMany({
          where: { id: { in: sessionIds } },
          data: {
            attended: 1,
            cancelled: 0,
            noShow: 0,
            painBefore: painBefore !== undefined ? painBefore : undefined,
            painAfter: painAfter !== undefined ? painAfter : undefined,
            syncStatus: 'PENDING',
            lastSyncAt: null
          }
        });

        for (const tId of treatmentIds) {
          await tx.treatment.update({
            where: { id: tId },
            data: { syncStatus: 'PENDING', lastSyncAt: null }
          });
        }
      });

      clearCache('invoices');
      return { success: true, count: sessionIds.length, treatmentCount: treatmentIds.length };
    } catch (error) {
      log.error('sessions', 'Failed to mark patient date attended', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  // === Mark all scheduled treatments for a patient on a specific date as no-show ===
  ipcMain.handle('mark-patient-date-no-show', async (_event, patientId: number, dateStr: string) => {
    try {
      const prisma = getPrisma();
      const safePatientId = assertId(patientId, 'patientId');
      patientId = safePatientId;
      if (!dateStr) throw new Error('Date is required');

      const startDate = new Date(dateStr + 'T00:00:00.000Z');
      const endDate = new Date(dateStr + 'T23:59:59.999Z');

      const sessions = await prisma.treatmentSession.findMany({
        where: {
          date: { gte: startDate, lte: endDate },
          isHoliday: 0,
          treatment: {
            invoice: {
              patientId
            }
          }
        }
      });

      if (sessions.length === 0) {
        return { success: false, error: 'No scheduled treatment sessions found for this patient on this date' };
      }

      const sessionIds = sessions.map(s => s.id);
      const treatmentIds = Array.from(new Set(sessions.map(s => s.treatmentId)));

      await prisma.$transaction(async (tx) => {
        await tx.treatmentSession.updateMany({
          where: { id: { in: sessionIds } },
          data: {
            noShow: 1,
            attended: 0,
            cancelled: 0,
            syncStatus: 'PENDING',
            lastSyncAt: null
          }
        });

        for (const tId of treatmentIds) {
          await tx.treatment.update({
            where: { id: tId },
            data: { syncStatus: 'PENDING', lastSyncAt: null }
          });
        }
      });

      clearCache('invoices');
      return { success: true, count: sessionIds.length };
    } catch (error) {
      log.error('sessions', 'Failed to mark patient date no-show', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  // === New: bulk-mark-today-attended ===
  // For the treatment-row header on the TreatmentSessionPanel: marks every
  // not-yet-finalized session with date == today as attended in one shot.
  ipcMain.handle('bulk-mark-today-attended', async (_event, treatmentId: number) => {
    try {
      const prisma = getPrisma();
      const safeTreatmentId = assertId(treatmentId, 'treatmentId');
      treatmentId = safeTreatmentId;
      const today = new Date().toISOString().split('T')[0];
      const result = await prisma.treatmentSession.updateMany({
        where: {
          treatmentId,
          date: { gte: new Date(today + 'T00:00:00.000Z'), lte: new Date(today + 'T23:59:59.999Z') },
          attended: 0,
          cancelled: 0,
          noShow: 0,
          isHoliday: 0
        },
        data: {
          attended: 1,
          cancelled: 0,
          noShow: 0,
          syncStatus: 'PENDING',
          lastSyncAt: null
        }
      });
      if (result.count > 0) {
        await bumpTreatmentToPending(prisma, treatmentId);
        clearCache('invoices');
      }
      return { success: true, count: result.count };
    } catch (error) {
      log.error('sessions', 'Failed to bulk-mark today attended', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  // === New: get-calendar-sessions ===
  //
  // Powers the /calendar page. Returns every session whose `date` falls in
  // [fromIso, toIso], joined to its treatment + invoice + patient for inline
  // rendering. Across all patients (unlike get-today-sessions which is also
  // date-bounded but only matches today — kept separate because both have
  // distinct query + return shapes).
  ipcMain.handle('get-calendar-sessions', async (_event, fromIso?: string, toIso?: string) => {
    try {
      const prisma = getPrisma();
      const today = new Date().toISOString().split('T')[0];
      // Default to current calendar month if no range supplied.
      const from = fromIso
        ? new Date(fromIso + 'T00:00:00.000Z')
        : new Date(new Date(today).getFullYear(), new Date(today).getMonth(), 1);
      const to = toIso
        ? new Date(toIso + 'T23:59:59.999Z')
        : new Date(new Date(today).getFullYear(), new Date(today).getMonth() + 1, 0, 23, 59, 59, 999);

      const sessions = await prisma.treatmentSession.findMany({
        where: { date: { gte: from, lte: to } },
        select: SESSION_SUMMARY_SELECT,
        orderBy: { date: 'asc' }
      });
      return { success: true, sessions: sessions.map(hydrateSession) };
    } catch (error) {
      log.error('sessions', 'Failed to fetch calendar sessions', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });

  // === New: get-session-analytics ===
  //
  // Powers the "Session Analytics" section of the Reports page. Computes
  // attendance, no-show, completion, treatment-completion and average pain
  // relief across all sessions whose `date` falls in [fromIso, toIso],
  // partitioned by day so the Reports page can chart attendance over time
  // the same way it charts revenue.
  //
  // Excludes holidays (isHoliday=1) from every denominator — they're clinic
  // closure days, not clinical outcomes. Pending sessions (no flag set) are
  // included in the totals bucket so "completion rate" doesn't read as 100%
  // the moment every booked session is either attended or no-show.
  ipcMain.handle('get-session-analytics', async (_event, fromIso: string, toIso: string) => {
    try {
      const prisma = getPrisma();
      const from = new Date(fromIso + 'T00:00:00.000Z');
      const to = new Date(toIso + 'T23:59:59.999Z');

      const sessions = await prisma.treatmentSession.findMany({
        where: { date: { gte: from, lte: to } },
        include: { treatment: { select: { sessions: true } } }
      });

      // Bucket by yyyy-MM-dd for the daily attendance chart.
      const dayMap = new Map<string, { date: string; attended: number; noShow: number; cancelled: number; pending: number }>();

      let attended = 0, noShow = 0, cancelled = 0, pending = 0, withPain = 0, painReliefSum = 0;
      // Treatment completion = treatments whose attendedCount === planned total.
      // We aggregate by treatmentId then decide.
      const treatAgg = new Map<number, { planned: number; attended: number }>();

      for (const s of sessions) {
        if (s.isHoliday === 1) continue; // clinic closure — not a clinical event
        const dateIso = s.date ? s.date.toISOString().split('T')[0] : 'no-date';
        if (!dayMap.has(dateIso)) dayMap.set(dateIso, { date: dateIso, attended: 0, noShow: 0, cancelled: 0, pending: 0 });
        const bucket = dayMap.get(dateIso)!;

        if (s.attended === 1) { attended++; bucket.attended++; }
        else if (s.noShow === 1) { noShow++; bucket.noShow++; }
        else if (s.cancelled === 1) { cancelled++; bucket.cancelled++; }
        else { pending++; bucket.pending++; }

        if (s.attended === 1 && s.painBefore !== null && s.painAfter !== null) {
          withPain++;
          painReliefSum += (Number(s.painBefore) - Number(s.painAfter));
        }

        const planned = (s.treatment as any)?.sessions || 0;
        const ta = treatAgg.get(s.treatmentId) ?? { planned, attended: 0 };
        if (s.attended === 1) ta.attended++;
        treatAgg.set(s.treatmentId, ta);
      }

      const totalFinalized = attended + noShow + cancelled;
      const totalBooked = totalFinalized + pending;
      const completedTreatments = Array.from(treatAgg.values()).filter(t => t.planned > 0 && t.attended >= t.planned).length;
      const activeTreatments = treatAgg.size;

      return {
        success: true,
        analytics: {
          totals: {
            attended,
            noShow,
            cancelled,
            pending,
            totalBooked,
            attendanceRate: (attended + noShow) > 0 ? Number((attended / (attended + noShow) * 100).toFixed(1)) : 0,
            completionRate: totalBooked > 0 ? Number((attended / totalBooked * 100).toFixed(1)) : 0,
            noShowRate: (attended + noShow) > 0 ? Number((noShow / (attended + noShow) * 100).toFixed(1)) : 0,
            cancellationRate: totalFinalized > 0 ? Number((cancelled / totalFinalized * 100).toFixed(1)) : 0,
            avgPainRelief: withPain > 0 ? Number((painReliefSum / withPain).toFixed(2)) : 0,
            treatmentCompletionRate: activeTreatments > 0 ? Number((completedTreatments / activeTreatments * 100).toFixed(1)) : 0,
            completedTreatments,
            activeTreatments
          },
          daily: Array.from(dayMap.values()).sort((a, b) => a.date.localeCompare(b.date))
        }
      };
    } catch (error) {
      log.error('sessions', 'Failed to fetch session analytics', { error: error instanceof Error ? error.message : String(error) });
      return { success: false, error: redactError(error) };
    }
  });
}
