import axios from 'axios';
import http from '../services/http';
import { PrismaClient } from '@prisma/client';
import { getPrismaClient } from '../database/prisma';
import { BrowserWindow } from 'electron';
import { logger } from '../utils/logger';
import { clearAllCache } from '../utils/readCache';

export class PrismaSyncEngine {
  private prisma: PrismaClient;
  private backendUrl: string;
  private syncInterval: NodeJS.Timeout | null = null;
  private isSyncing: boolean = false;
  private pendingSync: boolean = false;

  // Azure App Service can cold-start; keep these >5s.
  private static readonly HEALTH_TIMEOUT_MS = 15_000;
  private static readonly STATUS_TIMEOUT_MS = 15_000;

  constructor(backendUrl: string) {
    this.prisma = getPrismaClient();
    this.backendUrl = backendUrl;
  }

  /**
   * Send notification to renderer process
   */
  private notifyRenderer(channel: string, data: any) {
    const windows = BrowserWindow.getAllWindows();
    if (windows.length > 0) {
      windows[0].webContents.send(channel, data);
    }
  }

  /**
   * Start automatic sync every 10 minutes (default)
   */
  startAutoSync(intervalMs: number = 10 * 60 * 1000) {
    if (this.syncInterval) {
      logger.debug('sync', 'Auto-sync already running');
      return;
    }

    logger.debug('sync', 'Auto-sync started', { intervalMinutes: intervalMs / 60000 });

    this.syncInterval = setInterval(() => {
      this.performSync().catch((err) => logger.error('sync', 'Interval sync failed', { error: String(err) }));
    }, intervalMs);
  }

  /**
   * Stop automatic sync
   */
  stopAutoSync() {
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
      this.syncInterval = null;
      logger.debug('sync', 'Auto-sync stopped');
    }
  }

  /**
   * Reset auto-sync timer (useful after manual sync)
   */
  resetAutoSyncTimer(intervalMs: number = 5 * 60 * 1000) {
    logger.debug('sync', 'Resetting auto-sync timer');
    this.stopAutoSync();
    this.startAutoSync(intervalMs);
  }

  /**
   * Smart Polling: Check if sync is needed
   */
  private async shouldSync(): Promise<{ shouldSync: boolean; message?: string; lastSyncTime?: string }> {
    try {
      // Check for local pending changes
      const pendingCount = await this.prisma.$transaction([
        this.prisma.patient.count({ where: { syncStatus: 'PENDING' } }),
        this.prisma.invoice.count({ where: { syncStatus: 'PENDING' } }),
        this.prisma.treatment.count({ where: { syncStatus: 'PENDING' } }),
        this.prisma.treatmentSession.count({ where: { syncStatus: 'PENDING' } })
      ]);
      const hasLocalChanges = pendingCount.some(count => count > 0);

      if (hasLocalChanges) {
        return { shouldSync: true, message: 'Local changes detected' };
      }

      // No local changes, check server status
      const lastSync = await this.prisma.syncLog.findFirst({
        where: { status: 'success' },
        orderBy: { createdAt: 'desc' }
      });

      if (!lastSync) {
        return { shouldSync: true, message: 'No previous sync found' };
      }

      // Start fetching server status
      const statusResponse = await http.get(`${this.backendUrl}/api/sync/status`, {
        timeout: PrismaSyncEngine.STATUS_TIMEOUT_MS
      });

      if (statusResponse.data.success) {
        const serverLastModified = new Date(statusResponse.data.lastModified).getTime();
        const localLastSync = new Date(lastSync.createdAt).getTime();

        if (serverLastModified <= localLastSync) {
          return {
            shouldSync: false,
            message: 'Skipped (No updates)',
            lastSyncTime: lastSync.createdAt.toISOString()
          };
        }
        return { shouldSync: true, message: 'Server updates detected' };
      }

      // If status check fails but didn't throw, assume sync needed to be safe
      return { shouldSync: true, message: 'Status check inconclusive' };

    } catch (error) {
      logger.warn('sync', 'Status check failed, falling back to safe full sync', {
        error: error instanceof Error ? error.message : String(error),
      });
      return { shouldSync: true, message: 'Status check failed' };
    }
  }

  /**
   * Perform a full bidirectional sync
   */
  async performSync(force: boolean = false): Promise<{ success: boolean; message: string; lastSyncTime?: string; errors?: string[]; stats?: any }> {
    if (this.isSyncing) {
      if (!force) { this.pendingSync = true; }
      logger.debug('sync', 'Skipped — sync already in progress', { queued: !force });
      return { success: true, message: !force ? 'Sync queued' : 'Sync already in progress' };
    }

    this.isSyncing = true;
    this.notifyProgress({
      stage: 'preparing',
      completed: 0,
      total: 0,
      percent: 5,
      message: 'Checking local database and connectivity...',
    });

    try {
      // Self-heal: remove duplicate local invoices (same invoiceNumber, different ids).
      // This was previously created by double-clicked Save & Print buttons leaving
      // two PENDING rows with the same number. Apply phase below would then crash
      // on the unique constraint when one of them got its cloudId bound.
      // Keep the row that already has a cloudId (the "blessed" one); fall back to
      // the lowest id (oldest row) if none have a cloudId.
      //
      // CRITICAL: NEVER delete a row whose syncStatus is PENDING. PENDING rows
      // contain local-only data that hasn't been pushed to the cloud yet —
      // deleting them silently discards a fresh save (the "invoice was created,
      // then vanished after sync" symptom). SYNCED rows are reproducible from
      // the cloud, so they're safe to dedupe.
      try {
        const dupGroups: any[] = await this.prisma.$queryRawUnsafe(
          `SELECT invoice_number FROM invoices
             WHERE sync_status = 'SYNCED'
             GROUP BY invoice_number HAVING COUNT(*) > 1`
        );
        let totalDeleted = 0;
        for (const grp of dupGroups) {
          const invoiceNum = grp?.invoice_number || grp?.invoiceNumber || (typeof grp === 'string' ? grp : null);
          if (!invoiceNum) continue;
          const rows = await this.prisma.invoice.findMany({
            where: { invoiceNumber: String(invoiceNum), syncStatus: 'SYNCED' },
            orderBy: [{ cloudId: 'desc' }, { id: 'asc' }]
          });
          const keep = rows[0];
          const drop = rows.slice(1);
          for (const d of drop) {
            const droppedTreatments = await this.prisma.treatment.count({ where: { invoiceId: d.id } });
            logger.warn('sync', 'Deduplicating SYNCED local invoice (same invoiceNumber, safe to drop)', {
              invoiceNumber: String(invoiceNum),
              keptId: keep.id,
              keptCloudId: keep.cloudId,
              droppedId: d.id,
              droppedCloudId: d.cloudId,
              droppedTreatments
            });
            await this.prisma.invoice.delete({ where: { id: d.id } });
            totalDeleted++;
          }
        }
        if (totalDeleted > 0) {
          logger.info('sync', 'Removed duplicate SYNCED local invoices', { totalDeleted, groups: dupGroups.length });
        }
      } catch (dedupError) {
        // Don't block sync on cleanup failure — log and continue.
        logger.warn('sync', 'Duplicate-invoice cleanup failed (continuing)', {
          error: dedupError instanceof Error ? dedupError.message : String(dedupError)
        });
      }


      // Check connectivity
      if (!await this.checkConnectivity()) {
        this.notifyProgress({
          stage: 'completed',
          completed: 0,
          total: 0,
          percent: 100,
          message: 'Offline — local mode active',
        });
        this.notifyRenderer('sync-completed', {
          timestamp: new Date().toISOString(),
          synced: { patients: 0, invoices: 0, treatments: 0, treatmentSessions: 0, presets: {} },
          message: 'Offline — local mode active'
        });
        return { success: false, message: 'No internet connection' };
      }

      logger.debug('sync', 'Checking sync status');

      // Run Smart Polling Check (Skip if forced)
      let check: { shouldSync: boolean; message?: string; lastSyncTime?: string } = { shouldSync: true, message: 'Forced sync' };
      if (!force) {
        check = await this.shouldSync();
      }

      if (!check.shouldSync) {
        logger.debug('sync', `Skipping: ${check.message}`);
        this.notifyProgress({
          stage: 'completed',
          completed: 0,
          total: 0,
          percent: 100,
          message: 'All data is up to date',
        });
        this.notifyRenderer('sync-completed', {
          timestamp: new Date().toISOString(),
          synced: { patients: 0, invoices: 0, treatments: 0, treatmentSessions: 0, presets: {} },
          message: 'All data is up to date'
        });
        return {
          success: true,
          message: check.message || 'Skipped',
          lastSyncTime: check.lastSyncTime
        };
      }

      logger.info('sync', 'Starting sync', { reason: check.message });

      // Determine incremental sync cursor.
      // If forced or no prior successful sync, backend will return ALL records.
      const lastSuccessfulSync = await this.prisma.syncLog.findFirst({
        where: { status: 'success' },
        orderBy: { createdAt: 'desc' }
      });
      const lastSyncTime = force ? null : (lastSuccessfulSync?.createdAt?.toISOString() ?? null);

      // === FETCH PENDING DATA ===
      // We query full objects immediately for upload
      const pendingPatients = await this.prisma.patient.findMany({ where: { syncStatus: 'PENDING' } });
      await new Promise(resolve => setTimeout(resolve, 10));

      const pendingInvoices = await this.prisma.invoice.findMany({
        where: { syncStatus: 'PENDING' },
        include: { patient: true }
      });
      await new Promise(resolve => setTimeout(resolve, 10));

      const pendingTreatments = await this.prisma.treatment.findMany({
        where: { syncStatus: 'PENDING' },
        include: { invoice: { include: { patient: true } } }
      });
      await new Promise(resolve => setTimeout(resolve, 10));

      const pendingTreatmentSessions = await this.prisma.treatmentSession.findMany({
        where: { syncStatus: 'PENDING' },
        include: { treatment: { include: { invoice: { include: { patient: true } } } } }
      });
      await new Promise(resolve => setTimeout(resolve, 10));

      // Self-heal: If any pending treatment/session has a parent invoice with null cloudId, include that invoice
      const invoiceUploadMap = new Map<number, any>();
      for (const inv of pendingInvoices) {
        invoiceUploadMap.set(inv.id, inv);
      }
      for (const tr of pendingTreatments) {
        if (tr.invoice && !tr.invoice.cloudId && !invoiceUploadMap.has(tr.invoice.id)) {
          invoiceUploadMap.set(tr.invoice.id, tr.invoice);
        }
      }
      for (const ts of pendingTreatmentSessions) {
        if (ts.treatment?.invoice && !ts.treatment.invoice.cloudId && !invoiceUploadMap.has(ts.treatment.invoice.id)) {
          invoiceUploadMap.set(ts.treatment.invoice.id, ts.treatment.invoice);
        }
      }

      // Self-heal: If any invoice to upload has a patient with null cloudId, include that patient
      const patientUploadMap = new Map<number, any>();
      for (const p of pendingPatients) {
        patientUploadMap.set(p.id, p);
      }
      for (const inv of invoiceUploadMap.values()) {
        if (inv.patient && !inv.patient.cloudId && !patientUploadMap.has(inv.patient.id)) {
          patientUploadMap.set(inv.patient.id, inv.patient);
        }
      }

      const uploadPatients = Array.from(patientUploadMap.values());
      const uploadInvoices = Array.from(invoiceUploadMap.values());

      logger.debug('sync', 'Pending items to upload', {
        patients: uploadPatients.length,
        invoices: uploadInvoices.length,
        treatments: pendingTreatments.length,
        treatmentSessions: pendingTreatmentSessions.length,
      });
      const [totalPatients, totalInvoices, totalTreatments] = await this.prisma.$transaction([
        this.prisma.patient.count(),
        this.prisma.invoice.count(),
        this.prisma.treatment.count(),
      ]);
      const dbEmpty = totalPatients === 0 && totalInvoices === 0 && totalTreatments === 0;
      logger.debug('sync', 'Local DB state', {
        empty: dbEmpty,
        totals: { patients: totalPatients, invoices: totalInvoices, treatments: totalTreatments },
      });

      // === PREPARE DATA FOR UPLOAD ===
      // Use incremental cursor when available; backend returns only updates since lastSyncTime.
      const normalizeUhidForSync = (value: unknown): string | null => {
        if (typeof value !== 'string') return null;
        const trimmed = value.trim();
        if (!trimmed) return null;

        // Do NOT affect local DB; only avoid syncing values that are very likely auto-generated.
        // (UUIDs / long random tokens). If the user entered UHID, it will typically be shorter.
        const uuidLike = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(trimmed);
        const longHex = /^[0-9a-f]{24,}$/i.test(trimmed);
        const longToken = /^[A-Za-z0-9_-]{24,}$/.test(trimmed);
        if (uuidLike || longHex || longToken) return null;

        return trimmed;
      };

      const patientsWithFilteredUhid = new Set<number>();

      const normalizePaymentMethodForSync = (value: unknown): 'Cash' | 'Card' | 'UPI' | 'Online' | 'Cheque' => {
        if (typeof value !== 'string') return 'Cash';
        const v = value.trim().toLowerCase();
        if (!v) return 'Cash';
        if (v === 'cash') return 'Cash';
        if (v === 'card' || v === 'debit' || v === 'credit') return 'Card';
        if (v === 'upi') return 'UPI';
        if (v === 'online' || v === 'netbanking' || v === 'bank') return 'Online';
        if (v === 'cheque' || v === 'check') return 'Cheque';
        return 'Cash';
      };

      const syncPayload = {
        lastSyncTime,
        patients: uploadPatients.map(p => ({
          id: p.id,
          cloudId: p.cloudId,
          firstName: p.firstName,
          lastName: p.lastName,
          age: p.age,
          gender: p.gender,
          phone: p.phone,
          uhid: (() => {
            const sanitized = normalizeUhidForSync((p as any).uhid);
            if (sanitized === null && (p as any).uhid && p.id) {
              patientsWithFilteredUhid.add(p.id);
            }
            return sanitized;
          })(),
          updatedAt: p.updatedAt ? new Date(p.updatedAt).toISOString() : new Date().toISOString()
        })),
        invoices: uploadInvoices.map(inv => {
          let cleanInvoiceNumber = String(inv.invoiceNumber || '').trim().replace(/^INV-?/i, '');
          if (!/^\d{4}$/.test(cleanInvoiceNumber)) {
            const digits = cleanInvoiceNumber.replace(/\D/g, '');
            cleanInvoiceNumber = digits.length >= 4 ? digits.slice(-4) : (digits || '1001').padStart(4, '0');
          }
          const rawStatus = String(inv.paymentStatus || 'unpaid').toLowerCase();
          const cleanPaymentStatus = ['paid', 'partial', 'unpaid', 'overdue'].includes(rawStatus) ? rawStatus : 'unpaid';

          return {
            id: inv.id,
            cloudId: inv.cloudId,
            invoiceNumber: cleanInvoiceNumber,
            patientId: inv.patientId,
            patientCloudId: inv.patient?.cloudId ?? null,
            date: inv.date,
            diagnosis: inv.diagnosis || '',
            notes: inv.notes || '',
            paymentMethod: normalizePaymentMethodForSync(inv.paymentMethod),
            TransactionId: inv.TransactionId,
            total: inv.total,
            discount: inv.discount,
            discountType: inv.discountType,
            paymentStatus: cleanPaymentStatus,
            amountPaid: inv.amountPaid,
            updatedAt: inv.updatedAt ? new Date(inv.updatedAt).toISOString() : new Date().toISOString()
          };
        }),
        treatments: pendingTreatments.map(t => ({
          id: t.id,
          cloudId: t.cloudId,
          invoiceId: t.invoiceId,
          invoiceCloudId: t.invoice?.cloudId ?? null,
          name: t.name,
          duration: t.duration || '',
          sessions: t.sessions,
          startDate: t.startDate,
          endDate: t.endDate,
          amount: t.amount,
          updatedAt: typeof t.updatedAt === 'string' ? t.updatedAt : t.updatedAt.toISOString()
        })),
        treatmentSessions: pendingTreatmentSessions.map(ts => {
          const rawProg = String(ts.progress || '').toLowerCase();
          const cleanProgress = ['improving', 'stable', 'worsening'].includes(rawProg) ? rawProg : null;
          return {
            id: ts.id,
            cloudId: ts.cloudId,
            treatmentCloudId: ts.treatment.cloudId,
            treatmentId: ts.treatmentId,
            sessionNumber: ts.sessionNumber,
            date: ts.date ? (ts.date instanceof Date ? ts.date.toISOString().split('T')[0] : String(ts.date).split('T')[0]) : null,
            attended: ts.attended,
            painBefore: ts.painBefore,
            painAfter: ts.painAfter,
            notes: ts.notes,
            exercisesPerformed: ts.exercisesPerformed,
            progress: cleanProgress,
            cancelled: ts.cancelled,
            noShow: ts.noShow ?? 0,
            isHoliday: ts.isHoliday ?? (ts.sessionNumber === -1 ? 1 : 0),
            rescheduledDate: ts.rescheduledDate ? (ts.rescheduledDate instanceof Date ? ts.rescheduledDate.toISOString().split('T')[0] : String(ts.rescheduledDate).split('T')[0]) : null,
            updatedAt: ts.updatedAt instanceof Date ? ts.updatedAt.toISOString() : new Date(ts.updatedAt).toISOString()
          };
        })
      };

      const totalItems = pendingPatients.length + pendingInvoices.length + pendingTreatments.length + pendingTreatmentSessions.length;
      // Calculate dynamic timeout: 30 seconds base + 500ms per item being synced. Max 5 minutes.
      const dynamicTimeout = Math.min(300000, Math.max(30000, 10000 + (totalItems * 500)));

      logger.debug('sync', 'Uploading payload', {
        url: `${this.backendUrl}/api/sync`,
        totalItems,
        timeoutMs: dynamicTimeout,
        mode: lastSyncTime ? 'incremental' : 'full',
      });

      const response = await http.post(
        `${this.backendUrl}/api/sync`,
        syncPayload,
        {
          timeout: dynamicTimeout,
          headers: { 'Content-Type': 'application/json' }
        }
      );

      const { synced, updates } = response.data;

      logger.debug('sync', 'Backend response received', {
        synced: {
          patients: synced?.patients?.length || 0,
          invoices: synced?.invoices?.length || 0,
          treatments: synced?.treatments?.length || 0,
        },
        updates: {
          patients: updates?.patients?.length || 0,
          invoices: updates?.invoices?.length || 0,
          treatments: updates?.treatments?.length || 0,
        },
      });

      // Helper to run Prisma operations in chunked transactions (40-50 per tx) with guaranteed OS event-loop yielding
      const executeInChunks = async (ops: any[], chunkSize = 40) => {
        for (let i = 0; i < ops.length; i += chunkSize) {
          const chunk = ops.slice(i, i + chunkSize);
          if (chunk.length > 0) {
            await this.prisma.$transaction(chunk);
            // Yield Node event loop to allow Chromium & Windows OS message pump to process window messages
            await new Promise(resolve => setTimeout(resolve, 20));
          }
        }
      };

      // === UPDATE LOCAL DB WITH CLOUD IDs (Batched Transactions) ===

      // Update patients with cloud IDs
      const syncedPatientOps = (synced.patients || [])
        .filter((p: any) => p.localId && p.cloudId)
        .map((p: any) => {
          const shouldClearUhid = patientsWithFilteredUhid.has(p.localId);
          return this.prisma.patient.update({
            where: { id: p.localId },
            data: {
              cloudId: p.cloudId,
              syncStatus: 'SYNCED',
              lastSyncAt: new Date(),
              ...(shouldClearUhid ? { uhid: null } : {})
            }
          });
        });
      await executeInChunks(syncedPatientOps);

      // Update invoices with cloud IDs
      const syncedInvoiceOps = (synced.invoices || [])
        .filter((inv: any) => inv.localId && inv.cloudId)
        .map((inv: any) => {
          if (inv.newNumber && inv.newNumber !== inv.originalNumber) {
            logger.error('sync', 'Backend tried to change invoice number - refused', {
              originalNumber: inv.originalNumber,
              attemptedNewNumber: inv.newNumber,
            });
          }
          return this.prisma.invoice.update({
            where: { id: inv.localId },
            data: {
              cloudId: inv.cloudId,
              syncStatus: 'SYNCED',
              lastSyncAt: new Date()
            }
          });
        });
      await executeInChunks(syncedInvoiceOps);

      // Update treatments with cloud IDs
      const syncedTreatmentOps = (synced.treatments || [])
        .filter((t: any) => t.localId && t.cloudId)
        .map((t: any) =>
          this.prisma.treatment.update({
            where: { id: t.localId },
            data: {
              cloudId: t.cloudId,
              syncStatus: 'SYNCED',
              lastSyncAt: new Date()
            }
          })
        );
      await executeInChunks(syncedTreatmentOps);

      // Update treatment sessions with cloud IDs
      const syncedSessionOps = (synced.treatmentSessions || [])
        .filter((ts: any) => ts.localId && ts.cloudId)
        .map((ts: any) =>
          this.prisma.treatmentSession.update({
            where: { id: ts.localId },
            data: {
              cloudId: ts.cloudId,
              syncStatus: 'SYNCED',
              lastSyncAt: new Date()
            }
          })
        );
      await executeInChunks(syncedSessionOps);

      // === APPLY CLOUD UPDATES WITH FAST IN-MEMORY INDEXING ===
      logger.debug('sync', 'Applying cloud updates', {
        patients: updates.patients?.length || 0,
        invoices: updates.invoices?.length || 0,
        treatments: updates.treatments?.length || 0,
        treatmentSessions: updates.treatmentSessions?.length || 0,
      });

      if ((updates.patients?.length || 0) === 0 && (updates.invoices?.length || 0) === 0 && (updates.treatments?.length || 0) === 0) {
        logger.debug('sync', 'Backend returned zero updates — cloud may be empty or sync endpoint issue');
      }

      // 1. Pre-index Patients
      const allLocalPatients = await this.prisma.patient.findMany();
      const patientByCloudId = new Map<number, typeof allLocalPatients[0]>();
      const patientByIdentity = new Map<string, typeof allLocalPatients[0]>();
      for (const p of allLocalPatients) {
        if (p.cloudId) patientByCloudId.set(p.cloudId, p);
        const identKey = `${p.firstName.trim().toLowerCase()}|${p.lastName.trim().toLowerCase()}|${p.phone.trim()}`;
        if (!patientByIdentity.has(identKey)) {
          patientByIdentity.set(identKey, p);
        }
      }

      const patientWriteOps: any[] = [];
      for (const cloudPatient of updates.patients || []) {
        let localPatient = patientByCloudId.get(cloudPatient.id);
        if (!localPatient) {
          const identKey = `${cloudPatient.firstName.trim().toLowerCase()}|${cloudPatient.lastName.trim().toLowerCase()}|${cloudPatient.phone.trim()}`;
          const orphan = patientByIdentity.get(identKey);
          if (orphan && !orphan.cloudId) {
            localPatient = orphan;
            logger.debug('sync', 'Re-binding orphan local patient to cloud ID', {
              firstName: cloudPatient.firstName,
              lastName: cloudPatient.lastName,
              phone: cloudPatient.phone,
              cloudId: cloudPatient.id,
            });
          }
        }

        const patientData = {
          cloudId: cloudPatient.id,
          firstName: cloudPatient.firstName,
          lastName: cloudPatient.lastName,
          age: cloudPatient.age,
          gender: cloudPatient.gender,
          phone: cloudPatient.phone,
          uhid: cloudPatient.uhid,
          syncStatus: 'SYNCED',
          lastSyncAt: new Date()
        };

        if (localPatient) {
          patientWriteOps.push(this.prisma.patient.update({
            where: { id: localPatient.id },
            data: patientData
          }));
        } else {
          patientWriteOps.push(this.prisma.patient.create({ data: patientData }));
        }
      }
      await executeInChunks(patientWriteOps, 40);

      // Re-index local patients map after updates/creates
      const refreshedPatients = await this.prisma.patient.findMany();
      patientByCloudId.clear();
      patientByIdentity.clear();
      for (const p of refreshedPatients) {
        if (p.cloudId) patientByCloudId.set(p.cloudId, p);
        const identKey = `${p.firstName.trim().toLowerCase()}|${p.lastName.trim().toLowerCase()}|${p.phone.trim()}`;
        patientByIdentity.set(identKey, p);
      }

      // 2. Pre-index Invoices
      const allLocalInvoices = await this.prisma.invoice.findMany();
      const invoiceByCloudId = new Map<number, typeof allLocalInvoices[0]>();
      const invoiceByNumber = new Map<string, typeof allLocalInvoices[0]>();
      for (const inv of allLocalInvoices) {
        if (inv.cloudId) invoiceByCloudId.set(inv.cloudId, inv);
        invoiceByNumber.set(inv.invoiceNumber, inv);
      }

      const invoiceWriteOps: any[] = [];
      for (const cloudInvoice of updates.invoices || []) {
        const localPatient = patientByCloudId.get(cloudInvoice.patientId);
        if (!localPatient) {
          logger.warn('sync', 'Patient with cloud ID not found locally, skipping invoice', { patientCloudId: cloudInvoice.patientId, invoiceNumber: cloudInvoice.invoiceNumber });
          continue;
        }

        let localInvoice = invoiceByCloudId.get(cloudInvoice.id) || invoiceByNumber.get(cloudInvoice.invoiceNumber);

        const invoicePayload = {
          cloudId: cloudInvoice.id,
          patientId: localPatient.id,
          date: new Date(cloudInvoice.date),
          diagnosis: cloudInvoice.diagnosis,
          notes: cloudInvoice.notes || '',
          paymentMethod: normalizePaymentMethodForSync(cloudInvoice.paymentMethod),
          TransactionId: cloudInvoice.TransactionId,
          total: cloudInvoice.total,
          discount: cloudInvoice.discount,
          discountType: cloudInvoice.discountType,
          paymentStatus: cloudInvoice.paymentStatus,
          amountPaid: cloudInvoice.amountPaid,
          syncStatus: 'SYNCED',
          lastSyncAt: new Date()
        };

        if (localInvoice) {
          invoiceWriteOps.push(this.prisma.invoice.update({
            where: { id: localInvoice.id },
            data: invoicePayload
          }));
        } else {
          invoiceWriteOps.push(this.prisma.invoice.create({
            data: { ...invoicePayload, invoiceNumber: cloudInvoice.invoiceNumber }
          }));
        }
      }
      await executeInChunks(invoiceWriteOps, 40);

      // Re-index local invoices map after writes
      const refreshedInvoices = await this.prisma.invoice.findMany();
      invoiceByCloudId.clear();
      invoiceByNumber.clear();
      for (const inv of refreshedInvoices) {
        if (inv.cloudId) invoiceByCloudId.set(inv.cloudId, inv);
        if (inv.invoiceNumber) invoiceByNumber.set(inv.invoiceNumber, inv);
      }

      // 3. Pre-index Treatments
      const allLocalTreatments = await this.prisma.treatment.findMany();
      const treatmentByCloudId = new Map<number, typeof allLocalTreatments[0]>();
      const treatmentByInvoiceAndKey = new Map<string, typeof allLocalTreatments[0]>();
      for (const t of allLocalTreatments) {
        if (t.cloudId) treatmentByCloudId.set(t.cloudId, t);
        treatmentByInvoiceAndKey.set(`${t.invoiceId}|${t.name.trim().toLowerCase()}|${t.sessions}|${t.amount}`, t);
      }

      const treatmentWriteOps: any[] = [];
      for (const cloudTreatment of updates.treatments || []) {
        const localInvoice = invoiceByCloudId.get(cloudTreatment.invoiceId);
        if (!localInvoice) {
          logger.warn('sync', 'Invoice with cloud ID not found locally, skipping treatment', { invoiceCloudId: cloudTreatment.invoiceId, treatmentName: cloudTreatment.name });
          continue;
        }

        let localTreatment = treatmentByCloudId.get(cloudTreatment.id);
        if (!localTreatment) {
          const key = `${localInvoice.id}|${cloudTreatment.name.trim().toLowerCase()}|${cloudTreatment.sessions}|${cloudTreatment.amount}`;
          const orphan = treatmentByInvoiceAndKey.get(key);
          if (orphan && !orphan.cloudId) {
            localTreatment = orphan;
          }
        }

        const treatmentPayload = {
          cloudId: cloudTreatment.id,
          invoiceId: localInvoice.id,
          name: cloudTreatment.name,
          duration: cloudTreatment.duration || '',
          sessions: cloudTreatment.sessions,
          startDate: new Date(cloudTreatment.startDate),
          endDate: new Date(cloudTreatment.endDate),
          amount: cloudTreatment.amount,
          syncStatus: 'SYNCED',
          lastSyncAt: new Date()
        };

        if (localTreatment) {
          treatmentWriteOps.push(this.prisma.treatment.update({
            where: { id: localTreatment.id },
            data: treatmentPayload
          }));
        } else {
          treatmentWriteOps.push(this.prisma.treatment.create({ data: treatmentPayload }));
        }
      }
      await executeInChunks(treatmentWriteOps, 40);

      // Re-index local treatments map after writes
      const refreshedTreatments = await this.prisma.treatment.findMany();
      treatmentByCloudId.clear();
      for (const tr of refreshedTreatments) {
        if (tr.cloudId) treatmentByCloudId.set(tr.cloudId, tr);
      }

      // 4. Pre-index Treatment Sessions
      const allLocalSessions = await this.prisma.treatmentSession.findMany();
      const sessionByCloudId = new Map<number, typeof allLocalSessions[0]>();
      const sessionBySlot = new Map<string, typeof allLocalSessions[0]>();
      for (const s of allLocalSessions) {
        if (s.cloudId) sessionByCloudId.set(s.cloudId, s);
        if (!s.cloudId && s.isHoliday === 0) {
          sessionBySlot.set(`${s.treatmentId}_${s.sessionNumber}`, s);
        }
      }

      const sessionWriteOps: any[] = [];
      for (const cloudSession of updates.treatmentSessions || []) {
        const localTreatment = treatmentByCloudId.get(cloudSession.treatmentId);
        if (!localTreatment) {
          logger.warn('sync', 'Treatment with cloud ID not found locally, skipping treatment session', { treatmentCloudId: cloudSession.treatmentId });
          continue;
        }

        let localSession = sessionByCloudId.get(cloudSession.id);
        const cloudIsHoliday = (cloudSession as any).isHoliday === 1 || cloudSession.sessionNumber === -1;
        if (!localSession && !cloudIsHoliday) {
          localSession = sessionBySlot.get(`${localTreatment.id}_${cloudSession.sessionNumber}`);
        }

        const sessionPayload = {
          cloudId: cloudSession.id,
          treatmentId: localTreatment.id,
          sessionNumber: cloudSession.sessionNumber,
          date: cloudSession.date ? new Date(cloudSession.date) : null,
          attended: cloudSession.attended ?? 0,
          painBefore: cloudSession.painBefore ?? null,
          painAfter: cloudSession.painAfter ?? null,
          notes: cloudSession.notes ?? '',
          exercisesPerformed: cloudSession.exercisesPerformed ?? '',
          progress: cloudSession.progress ?? null,
          cancelled: cloudSession.cancelled ?? 0,
          noShow: (cloudSession as any).noShow ?? 0,
          isHoliday: (cloudSession as any).isHoliday ?? (cloudSession.sessionNumber === -1 ? 1 : 0),
          rescheduledDate: cloudSession.rescheduledDate ? new Date(cloudSession.rescheduledDate) : null,
          syncStatus: 'SYNCED',
          lastSyncAt: new Date()
        };

        if (localSession) {
          sessionWriteOps.push(this.prisma.treatmentSession.update({
            where: { id: localSession.id },
            data: sessionPayload
          }));
        } else {
          sessionWriteOps.push(this.prisma.treatmentSession.create({ data: sessionPayload }));
        }
      }
      await executeInChunks(sessionWriteOps, 40);

      // === CLEANUP: Remove local records not in cloud (cloud is source of truth) ===
      // ONLY cleanup if we successfully uploaded all pending changes
      // This prevents deleting local data that hasn't been synced yet
      const remainingPending = await this.prisma.$transaction([
        this.prisma.patient.count({ where: { syncStatus: 'PENDING' } }),
        this.prisma.invoice.count({ where: { syncStatus: 'PENDING' } }),
        this.prisma.treatment.count({ where: { syncStatus: 'PENDING' } }),
        this.prisma.treatmentSession.count({ where: { syncStatus: 'PENDING' } })
      ]);
      const hasPendingData = remainingPending.some(count => count > 0);

      if (hasPendingData) {
        logger.debug('sync', 'Skipping cleanup: pending local changes', {
          pending: {
            patients: remainingPending[0],
            invoices: remainingPending[1],
            treatments: remainingPending[2],
            treatmentSessions: remainingPending[3],
          },
        });
      } else if (!lastSyncTime) {
        // === DANGEROUS PATH — full sync cleanup ===
        //
        // Historically this branch wiped any local SYNCED row whose cloudId
        // was not present in `updates.invoices`. That's the right thing to do
        // when the cloud is the source of truth AND the cloud returned its
        // FULL snapshot. But it's the WRONG thing to do when the cloud DB has
        // been reset (Settings → "Reset Cloud Database") or when the cloud
        // backend misbehaves and returns only a subset — in both cases the
        // cleanup nukes valid local data. This is the bug that wiped ~76
        // invoices from the user's local DB.
        //
        // SAFETY GUARD: refuse the destructive delete entirely. The cloud
        // returning a "full snapshot" that doesn't include every locally-
        // SYNCED invoice is treated as a signal that the cloud may have been
        // reset, and we MUST NOT delete the local copy. The user can manually
        // re-push via Database Find → Delete → "everywhere" if they truly
        // want a row gone, or use the explicit Settings → "Reset Cloud"
        // workflow.
        const cloudPatientIds = (updates.patients || []).map((p: any) => p.id);
        const cloudInvoiceIds = (updates.invoices || []).map((i: any) => i.id);
        const cloudTreatmentIds = (updates.treatments || []).map((t: any) => t.id);

        // === DESTRUCTIVE CLEANUP — DISABLED ===
        //
        // Previously this block deleted every local SYNCED invoice whose
        // cloudId wasn't in `cloudInvoiceIds` (same for patients/treatments).
        // That logic assumes "if the cloud doesn't have it, it shouldn't be
        // local either". The assumption breaks in two real-world scenarios:
        //   1. The cloud DB was reset (Settings → "Reset Cloud Database", or
        //      a manual drop on the server). After reset, the cloud returns
        //      only the handful of newly-created rows. The cleanup would then
        //      wipe ALL other local SYNCED rows — destroying the user's
        //      entire invoice history. This is exactly the bug that nuked
        //      ~76 invoices from this clinic's local DB.
        //   2. The cloud backend is unreachable / flaky during the fetch and
        //      returns a partial snapshot. Again — destructive.
        //
        // The cost of leaving a stray local row around (cosmetic dupes) is
        // far less than the cost of permanently destroying the user's
        // invoice history. Cross-device consistency is enforced by the
        // re-binding/upsert logic elsewhere in this engine; deletion of a
        // local row should be a deliberate user action (Database Find →
        // Delete → everywhere), not an emergent side-effect of sync.
        const localSyncedInvoiceCount = await this.prisma.invoice.count({
          where: { syncStatus: 'SYNCED', cloudId: { not: null } }
        });
        const cloudInvoiceCount = cloudInvoiceIds.length;
        const ratio = localSyncedInvoiceCount > 0
          ? cloudInvoiceCount / localSyncedInvoiceCount
          : 1;
        if (cloudInvoiceCount === 0 || ratio < 0.5) {
          logger.warn('sync', 'Cloud snapshot looks reset/partial — refusing destructive cleanup to protect local data', {
            localSyncedInvoices: localSyncedInvoiceCount,
            cloudInvoices: cloudInvoiceCount,
            ratio: Number(ratio.toFixed(2)),
          });
          // Skip ALL destructive deletes on this cycle. The invoices we just
          // received still get upserted/created above; only the deletion
          // phase is skipped.
        } else {
          // Cloud count >= 50% of local SYNCED count — looks like a real
          // full sync. Run the cleanup.
          if (cloudPatientIds.length > 0) {
            const deletedPatients = await this.prisma.patient.deleteMany({
              where: {
                cloudId: { not: null, notIn: cloudPatientIds },
                syncStatus: 'SYNCED'
              }
            });
            if (deletedPatients.count > 0) {
              logger.debug('sync', 'Removed patients that no longer exist in cloud', { count: deletedPatients.count });
            }
          }

          // === INVOICE CLEANUP — PERMANENTLY DISABLED ===
          //
          // Invoices are financial records. Deleting them based on a cloud
          // server's response is too dangerous — a misconfigured sync, a
          // reset cloud DB, a network proxy that truncated the response, or
          // a backend bug can all return a partial snapshot. Once an invoice
          // is gone from local SQLite it cannot be recovered unless the user
          // has a manual backup.
          //
          // We previously attempted to gate this with a <50% ratio guard,
          // but "the cloud returned >50% of what we have locally" is still
          // not strong enough evidence to delete a financial record. The
          // ONLY path that should delete an invoice is:
          //   - DatabaseFind UI → user clicks Delete → "delete everywhere"
          //     (which calls a dedicated IPC and pushes the deletion to cloud)
          // Sync is additive/upsert-only for invoices by design.
          //
          // (Intentionally no `if (cloudInvoiceIds.length > 0)` block here.)

          if (cloudTreatmentIds.length > 0) {
            const deletedTreatments = await this.prisma.treatment.deleteMany({
              where: {
                cloudId: { not: null, notIn: cloudTreatmentIds },
                syncStatus: 'SYNCED'
              }
            });
            if (deletedTreatments.count > 0) {
              logger.debug('sync', 'Removed treatments that no longer exist in cloud', { count: deletedTreatments.count });
            }
          }

          const cloudSessionIds = (updates.treatmentSessions || []).map((s: any) => s.id);
          if (cloudSessionIds.length > 0) {
            const deletedSessions = await this.prisma.treatmentSession.deleteMany({
              where: { cloudId: { not: null, notIn: cloudSessionIds }, syncStatus: 'SYNCED' }
            });
            if (deletedSessions.count > 0) {
              logger.debug('sync', 'Removed treatment sessions no longer in cloud', { count: deletedSessions.count });
            }
          }
        }
      } else {
        logger.debug('sync', 'Skipping cleanup: incremental sync does not include full cloud snapshot');
      }

      // === SYNC TREATMENT & CLINICAL PRESETS (Fast & Bi-directional) ===
      let presetStats: { fetched: number; created: number; updated: number; unchanged: number; error?: string } = { fetched: 0, created: 0, updated: 0, unchanged: 0 };
      try {
        this.notifyProgress({
          stage: 'processing',
          completed: Math.round(totalItems * 0.9),
          total: totalItems,
          percent: 90,
          message: 'Synchronizing treatment & clinical presets...',
        });

        // 1. Treatment Presets
        const localTreatmentPresets = await this.prisma.treatmentPreset.findMany();
        const localTreatmentMap = new Map(localTreatmentPresets.map(p => [p.name, p]));

        const presetsResponse = await http.get(`${this.backendUrl}/api/presets`, { timeout: 10000 });
        if (presetsResponse.data.success && Array.isArray(presetsResponse.data.presets)) {
          const cloudPresets = presetsResponse.data.presets;
          presetStats.fetched += cloudPresets.length;

          if (cloudPresets.length === 0 && localTreatmentPresets.length > 0) {
            // Cloud has 0 presets, upload local presets in batches of 50
            try {
              for (let i = 0; i < localTreatmentPresets.length; i += 50) {
                const batch = localTreatmentPresets.slice(i, i + 50);
                await http.post(`${this.backendUrl}/api/presets/sync`, {
                  presets: batch.map(p => ({
                    name: String(p.name || '').trim(),
                    defaultSessions: Math.max(1, Number(p.defaultSessions) || 1),
                    pricePerSession: Math.max(0, Number(p.pricePerSession) || 0),
                  }))
                }, { timeout: 10000 });
              }
              logger.info('sync', 'Uploaded local treatment presets to cloud', { count: localTreatmentPresets.length });
            } catch (err) {
              logger.warn('sync', 'Failed to upload local presets to cloud', { error: String(err) });
            }
          } else if (cloudPresets.length > 0) {
            const presetOps: any[] = [];
            for (const cloudPreset of cloudPresets) {
              const local = localTreatmentMap.get(cloudPreset.name);
              if (local) {
                if (local.defaultSessions !== cloudPreset.defaultSessions || local.pricePerSession !== cloudPreset.pricePerSession) {
                  presetOps.push(this.prisma.treatmentPreset.update({
                    where: { id: local.id },
                    data: {
                      defaultSessions: cloudPreset.defaultSessions,
                      pricePerSession: cloudPreset.pricePerSession,
                    }
                  }));
                  presetStats.updated++;
                } else {
                  presetStats.unchanged++;
                }
              } else {
                presetOps.push(this.prisma.treatmentPreset.create({
                  data: {
                    name: cloudPreset.name,
                    defaultSessions: cloudPreset.defaultSessions,
                    pricePerSession: cloudPreset.pricePerSession,
                  }
                }));
                presetStats.created++;
              }
            }
            if (presetOps.length > 0) {
              await executeInChunks(presetOps, 40);
            }
          }
        }

        // 2. Clinical Presets
        const localClinicalPresets = await this.prisma.clinicalPreset.findMany();
        const localClinicalMap = new Map(localClinicalPresets.map(p => [`${p.category}:${p.name}`, p]));

        const clinicalResponse = await http.get(`${this.backendUrl}/api/clinical/presets`, { timeout: 10000 });
        if (clinicalResponse.data.success && Array.isArray(clinicalResponse.data.presets)) {
          const cloudClinical = clinicalResponse.data.presets;
          presetStats.fetched += cloudClinical.length;

          if (cloudClinical.length === 0 && localClinicalPresets.length > 0) {
            try {
              for (let i = 0; i < localClinicalPresets.length; i += 50) {
                const batch = localClinicalPresets.slice(i, i + 50);
                await http.post(`${this.backendUrl}/api/clinical/presets/sync`, {
                  presets: batch.map(p => ({
                    name: String(p.name || '').trim(),
                    category: p.category === 'exercise' ? 'exercise' : 'diagnosis',
                    frequency: Number(p.frequency) || 0,
                  }))
                }, { timeout: 10000 });
              }
              logger.info('sync', 'Uploaded local clinical presets to cloud', { count: localClinicalPresets.length });
            } catch (err) {
              logger.warn('sync', 'Failed to upload local clinical presets to cloud', { error: String(err) });
            }
          } else if (cloudClinical.length > 0) {
            const clinicalOps: any[] = [];
            for (const item of cloudClinical) {
              const local = localClinicalMap.get(`${item.category}:${item.name}`);
              if (local) {
                if (local.frequency !== item.frequency) {
                  clinicalOps.push(this.prisma.clinicalPreset.update({
                    where: { id: local.id },
                    data: { frequency: item.frequency }
                  }));
                }
              } else {
                clinicalOps.push(this.prisma.clinicalPreset.create({
                  data: {
                    name: item.name,
                    category: item.category,
                    frequency: item.frequency ?? 0,
                    syncStatus: 'SYNCED',
                  }
                }));
              }
            }
            if (clinicalOps.length > 0) {
              await executeInChunks(clinicalOps, 40);
            }
          }
        }
      } catch (presetError) {
        logger.debug('sync', 'Preset sync partial notice', { error: presetError instanceof Error ? presetError.message : String(presetError) });
      }

      // Log successful sync
      await this.prisma.syncLog.create({
        data: {
          tableName: 'all',
          recordId: 0,
          operation: 'SYNC',
          status: 'success',
          syncedAt: new Date()
        }
      });

      const syncTime = new Date().toISOString();
      const totalDownloaded = (updates.patients?.length || 0) + (updates.invoices?.length || 0) + (updates.treatments?.length || 0)
        + (updates.treatmentSessions?.length || 0);
      const totalUploaded = synced.patients.length + synced.invoices.length + synced.treatments.length
        + (synced.treatmentSessions?.length || 0);

      clearAllCache();
      logger.info('sync', 'Sync completed', {
        uploaded: { total: totalUploaded, patients: synced.patients.length, invoices: synced.invoices.length, treatments: synced.treatments.length, treatmentSessions: synced.treatmentSessions?.length || 0 },
        downloaded: { total: totalDownloaded, patients: updates.patients?.length || 0, invoices: updates.invoices?.length || 0, treatments: updates.treatments?.length || 0, treatmentSessions: updates.treatmentSessions?.length || 0 },
      });

      // Notify renderer process about sync completion
      this.notifyRenderer('sync-completed', {
        timestamp: syncTime,
        synced: {
          patients: synced.patients.length,
          invoices: synced.invoices.length,
          treatments: synced.treatments.length,
          treatmentSessions: synced.treatmentSessions?.length || 0,
          presets: presetStats
        },
        conflicts: response.data.conflicts || []
      });

      return {
        success: true,
        message: totalDownloaded > 0 
          ? `Downloaded ${totalDownloaded} records from cloud` 
          : totalUploaded > 0 
            ? `Uploaded ${totalUploaded} records to cloud`
            : 'All data is up to date',
        lastSyncTime: syncTime,
        stats: {
          uploaded: totalUploaded,
          downloaded: totalDownloaded,
          presets: presetStats
        },
        errors: []
      };

    } catch (error: any) {
      let detailedMessage = 'Sync failed';
      if (axios.isAxiosError(error) || error?.response) {
        const resData = error.response?.data;
        if (resData?.errors && Array.isArray(resData.errors) && resData.errors.length > 0) {
          const firstErr = resData.errors[0];
          const pathStr = firstErr.path ? ` [${firstErr.path}]` : '';
          detailedMessage = `Validation failed: ${firstErr.message}${pathStr}`;
        } else if (resData?.message) {
          detailedMessage = resData.message;
        } else if (error.message) {
          detailedMessage = error.message;
        }
      } else if (error instanceof Error) {
        detailedMessage = error.message;
      }

      logger.error('sync', 'Sync failed', { error: detailedMessage });

      // Notify renderer & progress HUD about the failure immediately
      this.notifyProgress({
        stage: 'error',
        completed: 0,
        total: 0,
        percent: 100,
        message: detailedMessage,
      });

      this.notifyRenderer('sync-failed', {
        message: detailedMessage,
        timestamp: new Date().toISOString()
      });

      // Log failed sync
      try {
        await this.prisma.syncLog.create({
          data: {
            tableName: 'all',
            recordId: 0,
            operation: 'SYNC',
            status: 'failed',
            errorMessage: detailedMessage
          }
        });
      } catch (logErr) {
        logger.warn('sync', 'Failed to write syncLog error', { error: String(logErr) });
      }

      return {
        success: false,
        message: detailedMessage
      };
    } finally {
      this.isSyncing = false;
      if (this.pendingSync) {
        this.pendingSync = false;
        logger.debug('sync', 'Running queued sync');
        this.performSync().catch((err) => {
          logger.error('sync', 'Queued re-sync failed', { error: err instanceof Error ? err.message : String(err) });
        });
      }
    }
  }

  /**
   * Check if backend is reachable
   */
  public async checkConnectivity(): Promise<boolean> {
    try {
      await http.get(`${this.backendUrl}/health`, {
        timeout: PrismaSyncEngine.HEALTH_TIMEOUT_MS
      });
      return true;
    } catch (err) {
      logger.debug('connectivity', 'Connectivity check failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /**
   * Get pending changes summary breakdown
   */
  public async getPendingSummary(): Promise<{
    total: number;
    patients: number;
    invoices: number;
    treatments: number;
    treatmentSessions: number;
  }> {
    const [patients, invoices, treatments, treatmentSessions] = await this.prisma.$transaction([
      this.prisma.patient.count({ where: { syncStatus: 'PENDING' } }),
      this.prisma.invoice.count({ where: { syncStatus: 'PENDING' } }),
      this.prisma.treatment.count({ where: { syncStatus: 'PENDING' } }),
      this.prisma.treatmentSession.count({ where: { syncStatus: 'PENDING' } }),
    ]);

    const total = patients + invoices + treatments + treatmentSessions;
    return {
      total,
      patients,
      invoices,
      treatments,
      treatmentSessions,
    };
  }

  /**
   * Broadcast real-time sync progress to renderer windows
   */
  public notifyProgress(progress: {
    stage: 'preparing' | 'uploading' | 'downloading' | 'processing' | 'completed' | 'error';
    completed: number;
    total: number;
    message: string;
    percent?: number;
  }) {
    this.notifyRenderer('sync-progress', progress);
  }

  /**
   * Get sync status with full entity breakdown, health check, and recent sync logs
   */
  async getSyncStatus() {
    const [
      pendingPatients,
      pendingInvoices,
      pendingTreatments,
      pendingSessions,
      totalPatients,
      totalInvoices,
      totalTreatments,
      totalSessions,
      totalTreatmentPresets,
      totalClinicalPresets,
      recentLogs
    ] = await this.prisma.$transaction([
      this.prisma.patient.count({ where: { syncStatus: 'PENDING' } }),
      this.prisma.invoice.count({ where: { syncStatus: 'PENDING' } }),
      this.prisma.treatment.count({ where: { syncStatus: 'PENDING' } }),
      this.prisma.treatmentSession.count({ where: { syncStatus: 'PENDING' } }),
      this.prisma.patient.count(),
      this.prisma.invoice.count(),
      this.prisma.treatment.count(),
      this.prisma.treatmentSession.count(),
      this.prisma.treatmentPreset.count(),
      this.prisma.clinicalPreset.count(),
      this.prisma.syncLog.findMany({
        take: 5,
        orderBy: { createdAt: 'desc' }
      })
    ]);

    const lastSuccessSync = recentLogs.find(l => l.status === 'success');

    let latencyMs = 0;
    let connected = false;
    try {
      const start = Date.now();
      await http.get(`${this.backendUrl}/health`, { timeout: 3000 });
      latencyMs = Date.now() - start;
      connected = true;
    } catch {
      connected = false;
    }

    return {
      pendingChanges: pendingPatients + pendingInvoices + pendingTreatments + pendingSessions,
      patients: pendingPatients,
      invoices: pendingInvoices,
      treatments: pendingTreatments,
      treatmentSessions: pendingSessions,
      pending: {
        patients: pendingPatients,
        invoices: pendingInvoices,
        treatments: pendingTreatments,
        treatmentSessions: pendingSessions,
      },
      totals: {
        patients: totalPatients,
        invoices: totalInvoices,
        treatments: totalTreatments,
        treatmentSessions: totalSessions,
        treatmentPresets: totalTreatmentPresets,
        clinicalPresets: totalClinicalPresets,
      },
      lastSync: lastSuccessSync?.createdAt || null,
      lastSyncStatus: lastSuccessSync ? 'success' : 'never',
      isSyncing: this.isSyncing,
      backendUrl: this.backendUrl,
      cloudHealth: {
        connected,
        latencyMs,
        url: this.backendUrl
      },
      recentLogs: recentLogs.map(l => ({
        id: l.id,
        operation: l.operation,
        status: l.status,
        errorMessage: l.errorMessage,
        syncedAt: l.syncedAt || l.createdAt,
        createdAt: l.createdAt
      }))
    };
  }

  /**
   * Reset sync timestamp to force a full sync from cloud
   */
  resetSyncTimestamp() {
    // Delete all sync logs to reset lastSyncTime to null
    return this.prisma.syncLog.deleteMany();
  }
}
