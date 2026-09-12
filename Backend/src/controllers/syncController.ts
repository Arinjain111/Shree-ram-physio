import { Request, Response } from 'express';
import prisma from '../lib/prisma';
import { SyncRequestSchema, validateOrThrow, type SyncRequest, type PatientSync, type InvoiceSync, type TreatmentSync, type TreatmentSessionSync } from '../schemas/validation.schema';
import { logger } from '../utils/logger';

interface SyncResult {
  synced: {
    patients: Array<{ localId?: number; cloudId: number }>;
    invoices: Array<{ localId?: number; cloudId: number; originalNumber?: string; newNumber?: string }>;
    treatments: Array<{ localId?: number; cloudId: number }>;
    treatmentSessions: Array<{ localId?: number; cloudId: number }>;
  };
  updates: {
    patients: Array<{ id: number; firstName: string; lastName: string; age: number; gender: string; phone: string; uhid: string | null; createdAt: Date; updatedAt: Date }>;
    invoices: Array<{ id: number; invoiceNumber: string; patientId: number; date: Date; diagnosis: string; notes: string; paymentMethod: string; TransactionId: string | null; total: number; createdAt: Date; updatedAt: Date; patient: { id: number; firstName: string; lastName: string; age: number; gender: string; phone: string; uhid: string | null; createdAt: Date; updatedAt: Date }; treatments: Array<{ id: number; invoiceId: number; name: string; duration: string; sessions: number; startDate: Date; endDate: Date; amount: number; createdAt: Date; updatedAt: Date }> }>;
    treatments: Array<{ id: number; invoiceId: number; name: string; duration: string; sessions: number; startDate: Date; endDate: Date; amount: number; createdAt: Date; updatedAt: Date }>;
    treatmentSessions: Array<{ id: number; treatmentId: number; sessionNumber: number; date: Date | null; attended: number; painBefore: number | null; painAfter: number | null; notes: string; exercisesPerformed: string; progress: string | null; cancelled: number; noShow: number; isHoliday: number; rescheduledDate: Date | null; createdAt: Date; updatedAt: Date }>;
  };
  conflicts: Array<{ localId?: number; originalNumber: string; newNumber: string; reason: string }>;
}

function normalizeUhid(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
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
      synced: {
        patients: [],
        invoices: [],
        treatments: [],
        treatmentSessions: []
      },
      updates: {
        patients: [],
        invoices: [],
        treatments: [],
        treatmentSessions: []
      },
      conflicts: []
    };
    const patientIdMap = new Map<number, number>();
    const invoiceIdMap = new Map<number, number>();
    const treatmentIdMap = new Map<number, number>();

    // === SYNC PATIENTS ===
    if (patients && patients.length > 0) {
      for (const patient of patients) {
        try {
          const p = patient as PatientSync;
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

          // Four-way match so the same patient never duplicates:
          //   1) cloudId is set              -> upsert by id (fast path, fresh sync)
          //   2) uhid is set (optional)      -> upsert by uhid (recover from previous failed syncs)
          //   3) UHID absent/not matched     -> case-insensitive, whitespace-trimmed identity match
          //   4) truly new patient           -> plain create
          let cloudPatient;

          // 1. Try match by cloudId (if provided)
          if (p.cloudId) {
            const existingById = await prisma.patient.findUnique({ where: { id: p.cloudId } });
            if (existingById) {
              cloudPatient = await prisma.patient.update({
                where: { id: existingById.id },
                data: patientData,
              });
            }
          }

          // 2. Try match by UHID (if UHID exists in payload - UHID is optional)
          if (!cloudPatient && uhid) {
            const existingByUhid = await prisma.patient.findUnique({ where: { uhid } });
            if (existingByUhid) {
              cloudPatient = await prisma.patient.update({
                where: { id: existingByUhid.id },
                data: patientData,
              });
            }
          }

          // 3. Try match by Identity (when UHID is absent):
          //    Case-insensitive, whitespace-trimmed firstName, lastName, and phone
          if (!cloudPatient && trimmedFirst && trimmedLast) {
            const phoneDigits = rawPhone.replace(/\D/g, '');
            const phoneCondition = phoneDigits.length >= 6
              ? { phone: { contains: phoneDigits.slice(-10) } }
              : (rawPhone ? { phone: rawPhone } : {});

            const existingByIdentity = await prisma.patient.findFirst({
              where: {
                firstName: { equals: trimmedFirst, mode: 'insensitive' },
                lastName: { equals: trimmedLast, mode: 'insensitive' },
                ...phoneCondition,
              },
            });
            if (existingByIdentity) {
              cloudPatient = await prisma.patient.update({
                where: { id: existingByIdentity.id },
                data: patientData,
              });
            }
          }

          // 4. Truly new patient
          if (!cloudPatient) {
            cloudPatient = await prisma.patient.create({ data: patientData });
          }

          if (p.id) {
            patientIdMap.set(p.id, cloudPatient.id);
          }

          result.synced.patients.push({
            cloudId: cloudPatient.id,
            ...(p.id !== undefined ? { localId: p.id } : {}),
          });
        } catch (err) {
          log.error('sync', 'Failed to sync patient', {
            name: `${(patient as any)?.firstName} ${(patient as any)?.lastName}`,
            error: err instanceof Error ? err.message : String(err),
          });
          // Continue with next patient instead of failing the entire batch
        }
      }
    }

  // === SYNC INVOICES ===
  if (invoices && invoices.length > 0) {
    for (const inv of invoices) {
      try {
        const invoice = inv as InvoiceSync;
        const resolvedPatientId =
          invoice.patientCloudId || (invoice.patientId ? patientIdMap.get(invoice.patientId) : undefined);

        if (!resolvedPatientId) {
          log.warn('sync', 'Cannot resolve patient ID for invoice', { invoiceNumber: invoice.invoiceNumber });
          continue;
        }

        // Verify patient exists before trying to create/update invoice
        const patientExists = await prisma.patient.findUnique({ where: { id: resolvedPatientId }, select: { id: true } });
        if (!patientExists) {
          log.warn('sync', 'Patient not found for invoice, skipping', { patientId: resolvedPatientId, invoiceNumber: invoice.invoiceNumber });
          continue;
        }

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

        let cloudInvoice;

        // 1. Try match by (patientId, invoiceNumber) to preserve uniqueness
        const existingByNumber = await prisma.invoice.findFirst({
          where: {
            patientId: resolvedPatientId,
            invoiceNumber: invoice.invoiceNumber,
          },
        });

        if (existingByNumber) {
          cloudInvoice = await prisma.invoice.update({
            where: { id: existingByNumber.id },
            data: invoiceData,
          });
        } else if (invoice.cloudId) {
          // 2. Try match by cloudId
          const existingById = await prisma.invoice.findUnique({ where: { id: invoice.cloudId } });
          if (existingById) {
            cloudInvoice = await prisma.invoice.update({
              where: { id: existingById.id },
              data: invoiceData,
            });
          }
        }

        // 3. Truly new invoice
        if (!cloudInvoice) {
          cloudInvoice = await prisma.invoice.create({ data: invoiceData });
        }

        result.synced.invoices.push({
          cloudId: cloudInvoice.id,
          ...(invoice.id !== undefined ? { localId: invoice.id } : {}),
        });
        if (invoice.id) {
          invoiceIdMap.set(invoice.id, cloudInvoice.id);
        }
      } catch (err) {
        log.error('sync', 'Failed to sync invoice', {
          invoiceNumber: (inv as any)?.invoiceNumber,
          error: err instanceof Error ? err.message : String(err),
        });
        // Continue with next invoice instead of failing the entire batch
      }
    }
  }
  // === SYNC TREATMENTS ===
  if (treatments && treatments.length > 0) {
    for (const tr of treatments) {
      try {
        const treatment = tr as TreatmentSync;
        const resolvedInvoiceId =
          treatment.invoiceCloudId || (treatment.invoiceId ? invoiceIdMap.get(treatment.invoiceId) : undefined);

        if (!resolvedInvoiceId) {
          log.warn('sync', 'Cannot resolve invoice ID for treatment', { name: treatment.name });
          continue;
        }

        // Verify that the parent invoice exists in the cloud database before attempting insert
        const parentInvoiceExists = await prisma.invoice.findUnique({
          where: { id: resolvedInvoiceId },
          select: { id: true },
        });

        if (!parentInvoiceExists) {
          log.warn('sync', 'Parent invoice not found in cloud DB, skipping treatment', {
            treatmentName: treatment.name,
            invoiceCloudId: resolvedInvoiceId,
          });
          continue;
        }

        const treatmentData = {
          invoiceId: resolvedInvoiceId,
          name: treatment.name,
          duration: treatment.duration || '',
          sessions: treatment.sessions,
          startDate: treatment.startDate,
          endDate: treatment.endDate,
          amount: treatment.amount,
        };

        // Three-way match (mirrors the patient dedup):
        //   1) identity match (invoiceId, name, sessions, amount) -> update
        //   2) cloudId match                                      -> update
        //   3) truly new treatment                                -> create
        let cloudTreatment;

        // 1. Try match by identity (invoiceId + name + sessions + amount)
        const existingByIdentity = await prisma.treatment.findFirst({
          where: {
            invoiceId: resolvedInvoiceId,
            name: treatment.name,
            sessions: treatment.sessions,
            amount: treatment.amount,
          },
        });
        if (existingByIdentity) {
          cloudTreatment = await prisma.treatment.update({
            where: { id: existingByIdentity.id },
            data: treatmentData,
          });
        }

        // 2. Try match by cloudId
        if (!cloudTreatment && treatment.cloudId) {
          const existingById = await prisma.treatment.findUnique({ where: { id: treatment.cloudId } });
          if (existingById) {
            cloudTreatment = await prisma.treatment.update({
              where: { id: existingById.id },
              data: treatmentData,
            });
          }
        }

        // 3. Truly new treatment
        if (!cloudTreatment) {
          cloudTreatment = await prisma.treatment.create({ data: treatmentData });
        }

        result.synced.treatments.push({
          cloudId: cloudTreatment.id,
          ...(treatment.id !== undefined ? { localId: treatment.id } : {}),
        });

        if (treatment.id) {
          treatmentIdMap.set(treatment.id, cloudTreatment.id);
        }
      } catch (err) {
        log.error('sync', 'Failed to sync treatment', {
          name: (tr as any)?.name,
          error: err instanceof Error ? err.message : String(err),
        });
        // Continue with next treatment instead of failing entire sync
      }
    }
  }

  // === SYNC TREATMENT SESSIONS ===
  if (treatmentSessions && treatmentSessions.length > 0) {
    for (const ts of treatmentSessions) {
      try {
        const session = ts as TreatmentSessionSync;
        const resolvedTreatmentId =
          session.treatmentCloudId || (session.treatmentId ? treatmentIdMap.get(session.treatmentId) : undefined);

        if (!resolvedTreatmentId) {
          log.warn('sync', 'Cannot resolve treatment ID for session', { treatmentId: session.treatmentId, sessionNumber: session.sessionNumber });
          continue;
        }

        // Verify that the parent treatment exists in the cloud database before attempting insert
        const parentTreatmentExists = await prisma.treatment.findUnique({
          where: { id: resolvedTreatmentId },
          select: { id: true },
        });

        if (!parentTreatmentExists) {
          log.warn('sync', 'Parent treatment not found in cloud DB, skipping session', {
            treatmentCloudId: resolvedTreatmentId,
            sessionNumber: session.sessionNumber,
          });
          continue;
        }

        const sessionData: any = {
          treatmentId: resolvedTreatmentId,
          sessionNumber: session.sessionNumber,
          date: session.date ? new Date(session.date) : null,
          attended: session.attended ?? 0,
          painBefore: session.painBefore ?? null,
          painAfter: session.painAfter ?? null,
          notes: session.notes ?? '',
          exercisesPerformed: session.exercisesPerformed ?? '',
          progress: session.progress ?? null,
          cancelled: session.cancelled ?? 0,
          noShow: (session as any).noShow ?? 0,
          isHoliday: (session as any).isHoliday ?? (session.sessionNumber === -1 ? 1 : 0),
          rescheduledDate: session.rescheduledDate ? new Date(session.rescheduledDate) : null,
        };

        let cloudSession;
        if (session.cloudId) {
          const existingById = await prisma.treatmentSession.findUnique({ where: { id: session.cloudId } });
          if (existingById) {
            cloudSession = await prisma.treatmentSession.update({
              where: { id: existingById.id },
              data: sessionData,
            });
          }
        }
        if (!cloudSession) {
          // Dedup by (treatmentId, sessionNumber) — but only for non-holiday
          // rows. Holidays share sessionNumber=-1, so deduping them would
          // collapse all holidays for a treatment into one slot. Holidays
          // are deduped by (treatmentId, isHoliday, date) only — `notes`
          // is treated as a last-write-wins payload field, so re-saving a
          // holiday on the same date with different notes updates the
          // existing row instead of creating a duplicate. (v2.6.0 audit:
          // previously the dedup also required matching `notes`, which
          // produced two cloud rows for the same (treatmentId, date)
          // whenever one had notes and the other didn't.)
          const isHoliday = sessionData.isHoliday === 1;
          let existing: any = null;
          if (!isHoliday) {
            existing = await prisma.treatmentSession.findFirst({
              where: {
                treatmentId: resolvedTreatmentId,
                sessionNumber: session.sessionNumber,
                isHoliday: 0,
              },
            });
          } else if (sessionData.date) {
            // Holidays: find the single existing row for the same
            // (treatmentId, date) if any. The notes field on the incoming
            // sessionData will overwrite the existing row's notes via the
            // `update({ data: sessionData })` call below — the most recent
            // write wins, which is the standard LWW contract for the rest
            // of the sync engine.
            existing = await prisma.treatmentSession.findFirst({
              where: {
                treatmentId: resolvedTreatmentId,
                isHoliday: 1,
                date: sessionData.date,
              },
            });
          }

          if (existing) {
            cloudSession = await prisma.treatmentSession.update({
              where: { id: existing.id },
              data: sessionData,
            });
          } else {
            cloudSession = await prisma.treatmentSession.create({ data: sessionData });
          }
        }

        result.synced.treatmentSessions.push({
          cloudId: cloudSession.id,
          ...(session.id !== undefined ? { localId: session.id } : {}),
        });
      } catch (err) {
        log.error('sync', 'Failed to sync treatment session', {
          treatmentId: (ts as any)?.treatmentId,
          sessionNumber: (ts as any)?.sessionNumber,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  // === FETCH UPDATES FROM CLOUD ===
  // On first sync (no lastSyncTime), fetch ALL records
  // On subsequent syncs, only fetch records updated since last sync
  const whereClause = lastSyncTime
    ? {
      updatedAt: {
        gte: new Date(lastSyncTime),
      },
    }
    : {}; // Empty where clause = fetch all

  log.debug('sync', lastSyncTime ? 'Fetching incremental updates' : 'Fetching full cloud snapshot', { since: lastSyncTime });

  // Get updated patients
  result.updates.patients = await prisma.patient.findMany({
    where: whereClause,
    orderBy: {
      updatedAt: 'desc',
    },
  });

  // Get updated invoices with relations
  result.updates.invoices = await prisma.invoice.findMany({
    where: whereClause,
    include: {
      patient: true,
      treatments: true,
    },
    orderBy: {
      updatedAt: 'desc',
    },
  });

  // Get updated treatments
  result.updates.treatments = await prisma.treatment.findMany({
    where: whereClause,
    orderBy: {
      updatedAt: 'desc',
    },
  });

  // Get updated treatment sessions
  result.updates.treatmentSessions = await prisma.treatmentSession.findMany({
    where: whereClause,
    orderBy: { updatedAt: 'desc' },
  });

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
    // Re-throw so the central error handler can render the response.
    // We still log here for visibility since sync errors are common and
    // worth tracking separately from generic 500s.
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
  // Errors now flow through the central `errorHandler` via `asyncHandler`
  // + `ApiError` rather than this controller rendering its own 500.
  // This keeps the failure shape uniform with every other mutating
  // endpoint (`{success, message, code?}` instead of ad-hoc JSON).
  const [lastPatient, lastInvoice, lastTreatment, lastSession] = await Promise.all([
    prisma.patient.findFirst({
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true },
    }),
    prisma.invoice.findFirst({
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true },
    }),
    prisma.treatment.findFirst({
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true },
    }),
    prisma.treatmentSession.findFirst({
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true },
    }),
  ]);

  const timestamps = [
    lastPatient?.updatedAt,
    lastInvoice?.updatedAt,
    lastTreatment?.updatedAt,
    lastSession?.updatedAt
  ].filter((d): d is Date => !!d);

  const lastModified = timestamps.length > 0
    ? new Date(Math.max(...timestamps.map(d => d.getTime())))
    : new Date(0);

  res.json({
    success: true,
    lastModified: lastModified.toISOString()
  });
};
