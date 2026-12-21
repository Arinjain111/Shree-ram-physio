import { Request, Response } from 'express';
import prisma from '../lib/prisma';
import {
  SyncRequestSchema,
  validateOrThrow,
  type SyncRequest,
  type PatientSync,
  type InvoiceSync,
  type TreatmentSync,
  type TreatmentSessionSync,
} from '../schemas/validation.schema';
import { logger } from '../utils/logger';

interface SyncResult {
  serverTimestamp: string;
  synced: {
    patients: Array<{ localId?: number; cloudId: number }>;
    invoices: Array<{ localId?: number; cloudId: number; originalNumber?: string; newNumber?: string }>;
    treatments: Array<{ localId?: number; cloudId: number }>;
    treatmentSessions: Array<{ localId?: number; cloudId: number }>;
  };
  failed: {
    patients: number;
    invoices: number;
    treatments: number;
    treatmentSessions: number;
  };
  errors: string[];
  updates: {
    patients: Array<{
      id: number;
      firstName: string;
      lastName: string;
      age: number;
      gender: string;
      phone: string;
      uhid: string | null;
      createdAt: Date;
      updatedAt: Date;
    }>;
    invoices: Array<{
      id: number;
      invoiceNumber: string;
      patientId: number;
      date: Date;
      diagnosis: string;
      notes: string;
      paymentMethod: string;
      TransactionId: string | null;
      total: number;
      discount: number;
      discountType: string;
      paymentStatus: string;
      amountPaid: number;
      createdAt: Date;
      updatedAt: Date;
    }>;
    treatments: Array<{
      id: number;
      invoiceId: number;
      name: string;
      duration: string;
      sessions: number;
      startDate: Date;
      endDate: Date;
      amount: number;
      createdAt: Date;
      updatedAt: Date;
    }>;
    treatmentSessions: Array<{
      id: number;
      treatmentId: number;
      sessionNumber: number;
      date: Date | null;
      attended: number;
      painBefore: number | null;
      painAfter: number | null;
      notes: string;
      exercisesPerformed: string;
      progress: string | null;
      cancelled: number;
      noShow: number;
      isHoliday: number;
      rescheduledDate: Date | null;
      createdAt: Date;
      updatedAt: Date;
    }>;
  };
  conflicts: Array<{ localId?: number; originalNumber: string; newNumber: string; reason: string }>;
}

function normalizeUhid(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function uniqueNumbers(values: Array<number | undefined | null>): number[] {
  return [...new Set(values.filter((v): v is number => typeof v === 'number' && !Number.isNaN(v)))];
}

function uniqueStrings(values: Array<string | undefined | null>): string[] {
  return [...new Set(values.filter((v): v is string => typeof v === 'string' && v.length > 0))];
}

/**
 * Executes a list of write operations in a single transaction for speed,
 * falling back to per-item execution only if the batch fails so a single
 * bad record never aborts the rest of the sync batch.
 */
async function executeBatchedWithIsolation<TItem, TResult>(
  items: TItem[],
  buildOp: (item: TItem) => Promise<TResult>,
  onSuccess: (item: TItem, res: TResult) => void,
  onError: (item: TItem, err: unknown) => void
): Promise<void> {
  if (items.length === 0) return;

  // Run in bounded concurrent chunks (10) so we get fast throughput without
  // exhausting the pg.Pool or rolling back healthy items on a single error.
  const CONCURRENCY = 10;
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    const chunk = items.slice(i, i + CONCURRENCY);
    const settled = await Promise.allSettled(chunk.map((item) => buildOp(item)));
    for (let j = 0; j < settled.length; j++) {
      const outcome = settled[j]!;
      const item = chunk[j]!;
      if (outcome.status === 'fulfilled') {
        onSuccess(item, outcome.value);
      } else {
        onError(item, outcome.reason);
      }
    }
  }
}

export const syncData = async (req: Request, res: Response) => {
  const log = logger.child({ fields: { endpoint: 'sync' } });
  log.debug('sync', 'Request received');

  const { lastSyncTime, patients, invoices, treatments, treatmentSessions } = validateOrThrow<SyncRequest>(
    SyncRequestSchema,
    req.body
  );

  log.info('sync', 'Sync request received', {
    incoming: {
      patients: patients?.length || 0,
      invoices: invoices?.length || 0,
      treatments: treatments?.length || 0,
      treatmentSessions: treatmentSessions?.length || 0,
    },
    mode: lastSyncTime ? 'incremental' : 'full',
  });

  try {
    const result: SyncResult = {
      serverTimestamp: new Date().toISOString(),
      synced: {
        patients: [],
        invoices: [],
        treatments: [],
        treatmentSessions: [],
      },
      failed: {
        patients: 0,
        invoices: 0,
        treatments: 0,
        treatmentSessions: 0,
      },
      errors: [],
      updates: {
        patients: [],
        invoices: [],
        treatments: [],
        treatmentSessions: [],
      },
      conflicts: [],
    };
    const recordFailure = (entity: keyof SyncResult['failed'], label: string, err: unknown) => {
      result.failed[entity]++;
      if (result.errors.length < 20) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push(`${entity} (${label}): ${msg}`);
      }
    };
    const patientIdMap = new Map<number, number>();
    const invoiceIdMap = new Map<number, number>();
    const treatmentIdMap = new Map<number, number>();

    // === SYNC PATIENTS (prefetched in bulk) ===
    if (patients && patients.length > 0) {
      const cloudIds = uniqueNumbers(patients.map((p) => (p as PatientSync).cloudId));
      const uhids = uniqueStrings(patients.map((p) => normalizeUhid((p as PatientSync).uhid)));
      const identityFilters = patients
        .map((raw) => {
          const p = raw as PatientSync;
          const first = (p.firstName || '').trim();
          const last = (p.lastName || '').trim();
          if (!first || !last) return null;
          return {
            firstName: { equals: first, mode: 'insensitive' as const },
            lastName: { equals: last, mode: 'insensitive' as const },
          };
        })
        .filter((f): f is NonNullable<typeof f> => f !== null);

      const [byIdRows, byUhidRows, byIdentityRows] = await Promise.all([
        cloudIds.length > 0 ? prisma.patient.findMany({ where: { id: { in: cloudIds } } }) : Promise.resolve([]),
        uhids.length > 0 ? prisma.patient.findMany({ where: { uhid: { in: uhids } } }) : Promise.resolve([]),
        identityFilters.length > 0
          ? prisma.patient.findMany({ where: { OR: identityFilters } })
          : Promise.resolve([]),
      ]);

      const existingById = new Map(byIdRows.map((r) => [r.id, r]));
      const existingByUhid = new Map(byUhidRows.filter((r) => r.uhid).map((r) => [r.uhid!, r]));
      const allLoadedPatients = [...byIdRows, ...byUhidRows, ...byIdentityRows];

      const findByIdentity = (first: string, last: string, rawPhone: string) => {
        const firstLower = first.toLowerCase();
        const lastLower = last.toLowerCase();
        const phoneDigits = rawPhone.replace(/\D/g, '');
        const phoneSuffix = phoneDigits.length >= 6 ? phoneDigits.slice(-10) : null;

        return allLoadedPatients.find((r) => {
          if (r.firstName.trim().toLowerCase() !== firstLower) return false;
          if (r.lastName.trim().toLowerCase() !== lastLower) return false;
          if (phoneSuffix) return r.phone.includes(phoneSuffix);
          if (rawPhone) return r.phone === rawPhone;
          return true;
        });
      };

      await executeBatchedWithIsolation(
        patients as PatientSync[],
        async (p) => {
          const uhid = normalizeUhid(p.uhid);
          const trimmedFirst = (p.firstName || '').trim();
          const trimmedLast = (p.lastName || '').trim();
          const rawPhone = (p.phone || '').trim();
          const patientData = {
            firstName: trimmedFirst,
            lastName: trimmedLast,
            age: p.age,
            gender: p.gender,
            phone: rawPhone,
            ...(uhid ? { uhid } : {}),
          };

          const matched =
            (p.cloudId ? existingById.get(p.cloudId) : undefined) ??
            (uhid ? existingByUhid.get(uhid) : undefined) ??
            (trimmedFirst && trimmedLast ? findByIdentity(trimmedFirst, trimmedLast, rawPhone) : undefined);

          if (matched) {
            const uhidOwner = uhid ? existingByUhid.get(uhid) : undefined;
            const updateData =
              uhid && uhidOwner && uhidOwner.id !== matched.id
                ? {
                    firstName: patientData.firstName,
                    lastName: patientData.lastName,
                    age: patientData.age,
                    gender: patientData.gender,
                    phone: patientData.phone,
                  }
                : patientData;
            if (uhid && uhidOwner && uhidOwner.id !== matched.id) {
              log.warn('sync', 'UHID already assigned to another cloud patient; updating without UHID', {
                patientId: matched.id,
                conflictingUhid: uhid,
                ownerId: uhidOwner.id,
              });
            }
            return prisma.patient.update({ where: { id: matched.id }, data: updateData });
          }
          return prisma.patient.create({ data: patientData });
        },
        (p, cloudPatient) => {
          if (p.id) {
            patientIdMap.set(p.id, cloudPatient.id);
          }
          result.synced.patients.push({
            cloudId: cloudPatient.id,
            ...(p.id !== undefined ? { localId: p.id } : {}),
          });
        },
        (p, err) => {
          const label = `${p?.firstName} ${p?.lastName}`.trim() || String(p?.id ?? 'unknown');
          recordFailure('patients', label, err);
          log.error('sync', 'Failed to sync patient', {
            name: label,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      );
    }

    // === SYNC INVOICES (prefetched in bulk) ===
    if (invoices && invoices.length > 0) {
      const candidateInvoices: Array<{ invoice: InvoiceSync; primaryPatientId: number | undefined; mappedPatientId: number | undefined }> = [];
      for (const inv of invoices) {
        const invoice = inv as InvoiceSync;
        const mappedPatientId = invoice.patientId ? patientIdMap.get(invoice.patientId) : undefined;
        const primaryPatientId = invoice.patientCloudId || mappedPatientId;
        if (!primaryPatientId && !mappedPatientId) {
          recordFailure('invoices', invoice.invoiceNumber || String(invoice.id ?? 'unknown'), 'Cannot resolve parent patient ID');
          log.warn('sync', 'Cannot resolve patient ID for invoice', { invoiceNumber: invoice.invoiceNumber });
          continue;
        }
        candidateInvoices.push({ invoice, primaryPatientId, mappedPatientId });
      }

      const candidatePatientIds = uniqueNumbers([
        ...candidateInvoices.map((x) => x.primaryPatientId),
        ...candidateInvoices.map((x) => x.mappedPatientId),
      ]);
      const existingPatients = candidatePatientIds.length > 0
        ? await prisma.patient.findMany({ where: { id: { in: candidatePatientIds } }, select: { id: true } })
        : [];
      const validPatientIds = new Set(existingPatients.map((p) => p.id));

      const resolvedInvoices: Array<{ invoice: InvoiceSync; resolvedPatientId: number }> = [];
      for (const { invoice, primaryPatientId, mappedPatientId } of candidateInvoices) {
        const resolvedPatientId =
          (primaryPatientId && validPatientIds.has(primaryPatientId) ? primaryPatientId : undefined) ??
          (mappedPatientId && validPatientIds.has(mappedPatientId) ? mappedPatientId : undefined);
        if (!resolvedPatientId) {
          const attemptedId = primaryPatientId ?? mappedPatientId ?? 0;
          recordFailure('invoices', invoice.invoiceNumber || String(invoice.id ?? 'unknown'), `Parent patient ${attemptedId} not found in cloud DB`);
          log.warn('sync', 'Patient not found for invoice, skipping', {
            patientId: attemptedId,
            invoiceNumber: invoice.invoiceNumber,
          });
          continue;
        }
        resolvedInvoices.push({ invoice, resolvedPatientId });
      }

      const resolvedPatientIds = uniqueNumbers(resolvedInvoices.map((x) => x.resolvedPatientId));
      const invoiceCloudIds = uniqueNumbers(resolvedInvoices.map((x) => x.invoice.cloudId));

      const [existingByNumberRows, existingByIdRows] = await Promise.all([
        resolvedPatientIds.length > 0
          ? prisma.invoice.findMany({
              where: {
                OR: resolvedInvoices.map((x) => ({
                  patientId: x.resolvedPatientId,
                  invoiceNumber: x.invoice.invoiceNumber,
                })),
              },
            })
          : Promise.resolve([]),
        invoiceCloudIds.length > 0
          ? prisma.invoice.findMany({ where: { id: { in: invoiceCloudIds } } })
          : Promise.resolve([]),
      ]);

      const invoiceByKey = new Map(existingByNumberRows.map((r) => [`${r.patientId}:${r.invoiceNumber}`, r]));
      const invoiceById = new Map(existingByIdRows.map((r) => [r.id, r]));

      await executeBatchedWithIsolation(
        resolvedInvoices,
        async ({ invoice, resolvedPatientId }) => {
          const invoiceData = {
            invoiceNumber: invoice.invoiceNumber,
            patientId: resolvedPatientId,
            date: invoice.date,
            diagnosis: invoice.diagnosis || '',
            notes: invoice.notes || '',
            paymentMethod: invoice.paymentMethod || 'Cash',
            TransactionId: invoice.TransactionId || null,
            total: invoice.total,
            discount: invoice.discount ?? 0,
            discountType: invoice.discountType || 'amount',
            paymentStatus: invoice.paymentStatus || 'unpaid',
            amountPaid: invoice.amountPaid ?? 0,
          };

          const matched =
            invoiceByKey.get(`${resolvedPatientId}:${invoice.invoiceNumber}`) ??
            (invoice.cloudId ? invoiceById.get(invoice.cloudId) : undefined);

          if (matched) {
            return prisma.invoice.update({ where: { id: matched.id }, data: invoiceData });
          }
          return prisma.invoice.create({ data: invoiceData });
        },
        ({ invoice }, cloudInvoice) => {
          result.synced.invoices.push({
            cloudId: cloudInvoice.id,
            ...(invoice.id !== undefined ? { localId: invoice.id } : {}),
          });
          if (invoice.id) {
            invoiceIdMap.set(invoice.id, cloudInvoice.id);
          }
        },
        ({ invoice }, err) => {
          recordFailure('invoices', invoice?.invoiceNumber || String(invoice?.id ?? 'unknown'), err);
          log.error('sync', 'Failed to sync invoice', {
            invoiceNumber: invoice?.invoiceNumber,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      );
    }

    // === SYNC TREATMENTS (prefetched in bulk) ===
    if (treatments && treatments.length > 0) {
      const candidateTreatments: Array<{ treatment: TreatmentSync; primaryInvoiceId: number | undefined; mappedInvoiceId: number | undefined }> = [];
      for (const tr of treatments) {
        const treatment = tr as TreatmentSync;
        const mappedInvoiceId = treatment.invoiceId ? invoiceIdMap.get(treatment.invoiceId) : undefined;
        const primaryInvoiceId = treatment.invoiceCloudId || mappedInvoiceId;
        if (!primaryInvoiceId && !mappedInvoiceId) {
          recordFailure('treatments', treatment.name || String(treatment.id ?? 'unknown'), 'Cannot resolve parent invoice ID');
          log.warn('sync', 'Cannot resolve invoice ID for treatment', { name: treatment.name });
          continue;
        }
        candidateTreatments.push({ treatment, primaryInvoiceId, mappedInvoiceId });
      }

      const candidateInvoiceIds = uniqueNumbers([
        ...candidateTreatments.map((x) => x.primaryInvoiceId),
        ...candidateTreatments.map((x) => x.mappedInvoiceId),
      ]);
      const existingInvoices = candidateInvoiceIds.length > 0
        ? await prisma.invoice.findMany({ where: { id: { in: candidateInvoiceIds } }, select: { id: true } })
        : [];
      const validInvoiceIds = new Set(existingInvoices.map((i) => i.id));

      const resolvedTreatments: Array<{ treatment: TreatmentSync; resolvedInvoiceId: number }> = [];
      for (const { treatment, primaryInvoiceId, mappedInvoiceId } of candidateTreatments) {
        const resolvedInvoiceId =
          (primaryInvoiceId && validInvoiceIds.has(primaryInvoiceId) ? primaryInvoiceId : undefined) ??
          (mappedInvoiceId && validInvoiceIds.has(mappedInvoiceId) ? mappedInvoiceId : undefined);
        if (!resolvedInvoiceId) {
          const attemptedId = primaryInvoiceId ?? mappedInvoiceId ?? 0;
          recordFailure('treatments', treatment.name || String(treatment.id ?? 'unknown'), `Parent invoice ${attemptedId} not found in cloud DB`);
          log.warn('sync', 'Parent invoice not found in cloud DB, skipping treatment', {
            treatmentName: treatment.name,
            invoiceCloudId: attemptedId,
          });
          continue;
        }
        resolvedTreatments.push({ treatment, resolvedInvoiceId });
      }

      const resolvedInvoiceIds = uniqueNumbers(resolvedTreatments.map((x) => x.resolvedInvoiceId));
      const treatmentCloudIds = uniqueNumbers(resolvedTreatments.map((x) => x.treatment.cloudId));

      const [treatmentsForInvoices, treatmentsByIdRows] = await Promise.all([
        resolvedInvoiceIds.length > 0
          ? prisma.treatment.findMany({ where: { invoiceId: { in: resolvedInvoiceIds } } })
          : Promise.resolve([]),
        treatmentCloudIds.length > 0
          ? prisma.treatment.findMany({ where: { id: { in: treatmentCloudIds } } })
          : Promise.resolve([]),
      ]);

      const treatmentByIdentity = new Map(
        treatmentsForInvoices.map((r) => [`${r.invoiceId}:${r.name}:${r.sessions}:${r.amount}`, r])
      );
      const treatmentById = new Map(treatmentsByIdRows.map((r) => [r.id, r]));

      await executeBatchedWithIsolation(
        resolvedTreatments,
        async ({ treatment, resolvedInvoiceId }) => {
          const treatmentData = {
            invoiceId: resolvedInvoiceId,
            name: treatment.name,
            duration: treatment.duration || '',
            sessions: treatment.sessions,
            startDate: treatment.startDate,
            endDate: treatment.endDate,
            amount: treatment.amount,
          };

          const matched =
            treatmentByIdentity.get(`${resolvedInvoiceId}:${treatment.name}:${treatment.sessions}:${treatment.amount}`) ??
            (treatment.cloudId ? treatmentById.get(treatment.cloudId) : undefined);

          if (matched) {
            return prisma.treatment.update({ where: { id: matched.id }, data: treatmentData });
          }
          return prisma.treatment.create({ data: treatmentData });
        },
        ({ treatment }, cloudTreatment) => {
          result.synced.treatments.push({
            cloudId: cloudTreatment.id,
            ...(treatment.id !== undefined ? { localId: treatment.id } : {}),
          });
          if (treatment.id) {
            treatmentIdMap.set(treatment.id, cloudTreatment.id);
          }
        },
        ({ treatment }, err) => {
          recordFailure('treatments', treatment?.name || String(treatment?.id ?? 'unknown'), err);
          log.error('sync', 'Failed to sync treatment', {
            name: treatment?.name,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      );
    }

    // === SYNC TREATMENT SESSIONS (prefetched in bulk) ===
    if (treatmentSessions && treatmentSessions.length > 0) {
      const candidateSessions: Array<{ session: TreatmentSessionSync; primaryTreatmentId: number | undefined; mappedTreatmentId: number | undefined }> = [];
      for (const ts of treatmentSessions) {
        const session = ts as TreatmentSessionSync;
        const mappedTreatmentId = session.treatmentId ? treatmentIdMap.get(session.treatmentId) : undefined;
        const primaryTreatmentId = session.treatmentCloudId || mappedTreatmentId;
        if (!primaryTreatmentId && !mappedTreatmentId) {
          recordFailure('treatmentSessions', `t=${session.treatmentId}#${session.sessionNumber}`, 'Cannot resolve parent treatment ID');
          log.warn('sync', 'Cannot resolve treatment ID for session', {
            treatmentId: session.treatmentId,
            sessionNumber: session.sessionNumber,
          });
          continue;
        }
        candidateSessions.push({ session, primaryTreatmentId, mappedTreatmentId });
      }

      const candidateTreatmentIds = uniqueNumbers([
        ...candidateSessions.map((x) => x.primaryTreatmentId),
        ...candidateSessions.map((x) => x.mappedTreatmentId),
      ]);
      const existingTreatments = candidateTreatmentIds.length > 0
        ? await prisma.treatment.findMany({ where: { id: { in: candidateTreatmentIds } }, select: { id: true } })
        : [];
      const validTreatmentIds = new Set(existingTreatments.map((t) => t.id));

      const resolvedSessions: Array<{ session: TreatmentSessionSync; resolvedTreatmentId: number }> = [];
      for (const { session, primaryTreatmentId, mappedTreatmentId } of candidateSessions) {
        const resolvedTreatmentId =
          (primaryTreatmentId && validTreatmentIds.has(primaryTreatmentId) ? primaryTreatmentId : undefined) ??
          (mappedTreatmentId && validTreatmentIds.has(mappedTreatmentId) ? mappedTreatmentId : undefined);
        if (!resolvedTreatmentId) {
          const attemptedId = primaryTreatmentId ?? mappedTreatmentId ?? 0;
          recordFailure('treatmentSessions', `t=${session.treatmentId}#${session.sessionNumber}`, `Parent treatment ${attemptedId} not found in cloud DB`);
          log.warn('sync', 'Parent treatment not found in cloud DB, skipping session', {
            treatmentCloudId: attemptedId,
            sessionNumber: session.sessionNumber,
          });
          continue;
        }
        resolvedSessions.push({ session, resolvedTreatmentId });
      }

      const resolvedTreatmentIds = uniqueNumbers(resolvedSessions.map((x) => x.resolvedTreatmentId));
      const sessionCloudIds = uniqueNumbers(resolvedSessions.map((x) => x.session.cloudId));

      const [sessionsForTreatments, sessionsByIdRows] = await Promise.all([
        resolvedTreatmentIds.length > 0
          ? prisma.treatmentSession.findMany({ where: { treatmentId: { in: resolvedTreatmentIds } } })
          : Promise.resolve([]),
        sessionCloudIds.length > 0
          ? prisma.treatmentSession.findMany({ where: { id: { in: sessionCloudIds } } })
          : Promise.resolve([]),
      ]);

      const sessionById = new Map(sessionsByIdRows.map((r) => [r.id, r]));
      const nonHolidayByKey = new Map<string, (typeof sessionsForTreatments)[number]>();
      const holidayByKey = new Map<string, (typeof sessionsForTreatments)[number]>();

      for (const row of sessionsForTreatments) {
        if (row.isHoliday === 0) {
          nonHolidayByKey.set(`${row.treatmentId}:${row.sessionNumber}`, row);
        } else if (row.isHoliday === 1 && row.date) {
          holidayByKey.set(`${row.treatmentId}:${row.date.getTime()}`, row);
        }
      }

      await executeBatchedWithIsolation(
        resolvedSessions,
        async ({ session, resolvedTreatmentId }) => {
          const isHoliday = ((session as any).isHoliday ?? (session.sessionNumber === -1 ? 1 : 0)) === 1;
          const parsedDate = session.date ? new Date(session.date) : null;
          const sessionData = {
            treatmentId: resolvedTreatmentId,
            sessionNumber: session.sessionNumber,
            date: parsedDate,
            attended: session.attended ?? 0,
            painBefore: session.painBefore ?? null,
            painAfter: session.painAfter ?? null,
            notes: session.notes ?? '',
            exercisesPerformed: session.exercisesPerformed ?? '',
            progress: session.progress ?? null,
            cancelled: session.cancelled ?? 0,
            noShow: (session as any).noShow ?? 0,
            isHoliday: isHoliday ? 1 : 0,
            rescheduledDate: session.rescheduledDate ? new Date(session.rescheduledDate) : null,
          };

          let matched = session.cloudId ? sessionById.get(session.cloudId) : undefined;
          if (!matched) {
            if (!isHoliday) {
              matched = nonHolidayByKey.get(`${resolvedTreatmentId}:${session.sessionNumber}`);
            } else if (parsedDate) {
              matched = holidayByKey.get(`${resolvedTreatmentId}:${parsedDate.getTime()}`);
            }
          }

          if (matched) {
            return prisma.treatmentSession.update({ where: { id: matched.id }, data: sessionData });
          }
          return prisma.treatmentSession.create({ data: sessionData });
        },
        ({ session }, cloudSession) => {
          result.synced.treatmentSessions.push({
            cloudId: cloudSession.id,
            ...(session.id !== undefined ? { localId: session.id } : {}),
          });
        },
        ({ session }, err) => {
          recordFailure('treatmentSessions', `t=${session?.treatmentId}#${session?.sessionNumber}`, err);
          log.error('sync', 'Failed to sync treatment session', {
            treatmentId: session?.treatmentId,
            sessionNumber: session?.sessionNumber,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      );
    }

    // === FETCH UPDATES FROM CLOUD (in parallel) ===
    const whereClause = lastSyncTime
      ? {
          updatedAt: {
            gte: new Date(lastSyncTime),
          },
        }
      : {};

    log.debug('sync', lastSyncTime ? 'Fetching incremental updates' : 'Fetching full cloud snapshot', {
      since: lastSyncTime,
    });

    // Capture server timestamp right before fetching updates so no writes made
    // after the snapshot can fall behind the client's next incremental cursor.
    result.serverTimestamp = new Date().toISOString();

    const [updatedPatients, updatedInvoices, updatedTreatments, updatedSessions] = await Promise.all([
      prisma.patient.findMany({ where: whereClause, orderBy: { updatedAt: 'desc' } }),
      prisma.invoice.findMany({ where: whereClause, orderBy: { updatedAt: 'desc' } }),
      prisma.treatment.findMany({ where: whereClause, orderBy: { updatedAt: 'desc' } }),
      prisma.treatmentSession.findMany({ where: whereClause, orderBy: { updatedAt: 'desc' } }),
    ]);

    // Ensure incremental invoice updates always include their parent patients
    // (e.g. if an invoice was updated directly in SQL or the client missed a patient).
    let finalPatients = updatedPatients;
    if (lastSyncTime && updatedInvoices.length > 0) {
      const includedPatientIds = new Set(updatedPatients.map((p) => p.id));
      const missingPatientIds = uniqueNumbers(
        updatedInvoices.map((inv) => inv.patientId).filter((pid) => !includedPatientIds.has(pid))
      );
      if (missingPatientIds.length > 0) {
        const extraPatients = await prisma.patient.findMany({
          where: { id: { in: missingPatientIds } },
        });
        finalPatients = [...updatedPatients, ...extraPatients];
      }
    }

    result.updates.patients = finalPatients;
    result.updates.invoices = updatedInvoices;
    result.updates.treatments = updatedTreatments;
    result.updates.treatmentSessions = updatedSessions;

    log.info('sync', 'Sync completed', {
      synced: {
        patients: result.synced.patients.length,
        invoices: result.synced.invoices.length,
        treatments: result.synced.treatments.length,
        treatmentSessions: result.synced.treatmentSessions.length,
      },
      updates: {
        patients: result.updates.patients.length,
        invoices: result.updates.invoices.length,
        treatments: result.updates.treatments.length,
        treatmentSessions: result.updates.treatmentSessions.length,
      },
      conflicts: result.conflicts.length,
    });

    res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    log.error('sync', 'Sync failed', {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      incoming: {
        patients: patients?.length || 0,
        invoices: invoices?.length || 0,
        treatments: treatments?.length || 0,
        treatmentSessions: treatmentSessions?.length || 0,
      },
      mode: lastSyncTime ? 'incremental' : 'full',
    });
    throw error;
  }
};

export const getSyncStatus = async (_req: Request, res: Response) => {
  const rows = await prisma.$queryRaw<Array<{ last_modified: Date }>>`
    SELECT GREATEST(
      COALESCE((SELECT MAX(updated_at) FROM patients), '1970-01-01T00:00:00Z'::timestamptz),
      COALESCE((SELECT MAX(updated_at) FROM invoices), '1970-01-01T00:00:00Z'::timestamptz),
      COALESCE((SELECT MAX(updated_at) FROM treatments), '1970-01-01T00:00:00Z'::timestamptz),
      COALESCE((SELECT MAX(updated_at) FROM treatment_sessions), '1970-01-01T00:00:00Z'::timestamptz)
    ) AS last_modified
  `;

  const lastModified = rows[0]?.last_modified ? new Date(rows[0].last_modified) : new Date(0);

  res.json({
    success: true,
    lastModified: lastModified.toISOString(),
  });
};
