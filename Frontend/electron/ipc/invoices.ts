import { ipcMain } from 'electron';
import { getPrismaClient } from '../database/prisma';
import { logError, logWarning } from '../utils/errorLogger';
import { logger } from '../utils/logger';
import { getCached, setCache, clearCache } from '../utils/readCache';
import axios from '../services/http';
import { getBackendUrl } from '../config/backend';
import { InvoiceDataSchema, validateData } from '../../src/schemas/validation.schema';

export function registerInvoiceHandlers() {
  const prisma = getPrismaClient();
  const backendUrl = getBackendUrl();

  function normalizeUhid(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  function normalizePhone(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  ipcMain.handle('save-invoice', async (_event, invoiceData: any) => {
    try {
      if (!prisma) {
        throw new Error('Prisma not initialized');
      }

      // Validate invoice data using Zod
      const validation = validateData(InvoiceDataSchema, invoiceData);

      if (!validation.success) {
        return {
          success: false,
          error: `Validation failed: ${validation.errors.join(', ')}`
        };
      }

      const validatedData = validation.data;

      const uhid = normalizeUhid(validatedData.patient.uhid);
      const phone = normalizePhone(validatedData.patient.phone);
      const trimmedFirst = (validatedData.patient.firstName || '').trim();
      const trimmedLast = (validatedData.patient.lastName || '').trim();

      // Check if patient exists or create new
      let patient = null as any;

      // 1. Direct Selection: local patient ID was passed from UI
      if (validatedData.patient.id) {
        patient = await prisma.patient.findUnique({
          where: { id: validatedData.patient.id }
        });
      }

      // 2. Try match by UHID (if UHID is provided - UHID is optional)
      if (!patient && uhid) {
        patient = await prisma.patient.findUnique({
          where: { uhid }
        });
      }

      // 3. Try match by cloudId
      if (!patient && validatedData.patient.cloudId) {
        patient = await prisma.patient.findFirst({
          where: { cloudId: validatedData.patient.cloudId }
        });
      }

      // 4. Fallback Identity Match (when UHID is absent):
      //    Case-insensitive, whitespace-trimmed name and normalized phone digits
      if (!patient) {
        const allLocalPatients = await prisma.patient.findMany();
        const rawDigits = phone ? phone.replace(/\D/g, '') : '';

        if (rawDigits.length >= 6) {
          patient = allLocalPatients.find(p => {
            const pFirst = (p.firstName || '').trim().toLowerCase();
            const pLast = (p.lastName || '').trim().toLowerCase();
            const pDigits = (p.phone || '').replace(/\D/g, '');
            return pFirst === trimmedFirst.toLowerCase() &&
                   pLast === trimmedLast.toLowerCase() &&
                   (pDigits.endsWith(rawDigits) || rawDigits.endsWith(pDigits));
          }) || null;
        }

        // If phone wasn't provided or didn't match, check if there is uniquely ONE patient with this exact name
        if (!patient && trimmedFirst && trimmedLast) {
          const nameMatches = allLocalPatients.filter(p => {
            const pFirst = (p.firstName || '').trim().toLowerCase();
            const pLast = (p.lastName || '').trim().toLowerCase();
            return pFirst === trimmedFirst.toLowerCase() && pLast === trimmedLast.toLowerCase();
          });
          if (nameMatches.length === 1) {
            patient = nameMatches[0];
          }
        }
      }

      const patientData = {
        firstName: trimmedFirst,
        lastName: trimmedLast,
        age: validatedData.patient.age,
        gender: validatedData.patient.gender,
        phone: phone || validatedData.patient.phone || '',
        ...(uhid ? { uhid } : {}),
        syncStatus: 'PENDING'
      };

      if (patient) {
        // Update patient info if changed
        patient = await prisma.patient.update({
          where: { id: patient.id },
          data: patientData
        });
      } else {
        // Create new patient
        patient = await prisma.patient.create({
          data: patientData
        });
      }

      // Convert total to number if it's a string
      const totalAmount = typeof validatedData.total === 'string'
        ? parseFloat(validatedData.total)
        : validatedData.total;
      const discountAmount = typeof validatedData.discount === 'string'
        ? parseFloat(validatedData.discount) || 0
        : (validatedData.discount ?? 0);

      // Idempotent save: if an invoice with the same number already exists
      // (e.g. user re-clicked Save & Print after canceling the print dialog,
      // or a previous save left a PENDING row), update it instead of creating
      // a duplicate that would later break the unique constraint on sync.
      // IMPORTANT: filter by patientId too. The cloud schema allows the same
      // invoiceNumber across different patients (@@unique([patientId, invoiceNumber])),
      // and the local SQLite schema is globally unique, so dedup must pick the
      // row that belongs to THIS patient only — otherwise patient B's save
      // would overwrite patient A's invoice just because they happened to get
      // the same auto-generated number.
      const existing = await prisma.invoice.findFirst({
        where: { invoiceNumber: validatedData.invoiceNumber, patientId: patient.id }
      });

      // === Normalize paymentStatus + amountPaid ===
      //
      // The UI dropdown runs its handler at click time, but the "Step 2:
      // payment status" section renders BEFORE "Step 3: treatments" — so
      // when the user marks an invoice "paid" with no treatments entered
      // yet, `setAmountPaid(totalAmount)` is called with totalAmount=0,
      // and amountPaid stays 0 even after the user later adds treatments.
      // The saved row then has `paymentStatus='paid'` but `amountPaid=0` —
      // an impossible state that the billing tab downstream reclassifies
      // to "partial, ₹0 paid", confusing the user.
      //
      // We re-derive a canonically-consistent (paymentStatus, amountPaid)
      // pair here regardless of what the UI sent:
      //   - paid      → amountPaid must equal total (set it if missing/0)
      //   - unpaid    → amountPaid must be 0
      //   - partial   → amountPaid must be in (0, total); if 0 or >= total,
      //                 fall back to a sensible default (total/2 is wrong;
      //                 instead demote status to unpaid if 0, or promote
      //                 to paid if >= total)
      //   - overdue   → treat like unpaid (no money received yet)
      const userAmountPaid = Number(validatedData.amountPaid ?? 0);
      const userStatus = validatedData.paymentStatus;
      let paymentStatus: 'paid' | 'partial' | 'unpaid';
      let amountPaid: number;

      if (userStatus === 'paid' || (userAmountPaid > 0 && userAmountPaid >= totalAmount)) {
        paymentStatus = 'paid';
        amountPaid = totalAmount;
      } else if (userStatus === 'unpaid' || userStatus === 'overdue' || userAmountPaid <= 0) {
        paymentStatus = 'unpaid';
        amountPaid = 0;
      } else if (userStatus === 'partial' || userAmountPaid > 0) {
        paymentStatus = 'partial';
        amountPaid = Math.min(userAmountPaid, totalAmount);
      } else {
        paymentStatus = 'unpaid';
        amountPaid = 0;
      }

      const invoiceRow = {
        invoiceNumber: validatedData.invoiceNumber,
        patientId: patient.id,
        date: new Date(validatedData.date),
        diagnosis: validatedData.diagnosis || '',
        notes: validatedData.notes || '',
        paymentMethod: validatedData.paymentMethod || 'Cash',
        TransactionId: validatedData.TransactionId || null,
        total: totalAmount,
        discount: discountAmount,
        discountType: validatedData.discountType || 'amount',
        paymentStatus,
        amountPaid,
        syncStatus: 'PENDING'
      };

      // Detect a cross-patient invoice-number collision BEFORE attempting the
      // create. The local SQLite `invoice_number` UNIQUE constraint would
      // otherwise throw a cryptic PrismaClientKnownRequestError; we instead
      // return a clear message so the renderer can surface a friendly toast
      // and the user can hit "Refresh" on the invoice-number field to pick
      // the next free number.
      if (!existing) {
        const crossPatientClash = await prisma.invoice.findFirst({
          where: { invoiceNumber: validatedData.invoiceNumber, patientId: { not: patient.id } },
          select: { id: true, patientId: true }
        });
        if (crossPatientClash) {
          return {
            success: false,
            error: `Invoice number ${validatedData.invoiceNumber} is already used by another patient. Please refresh the invoice number and try again.`,
            code: 'DUPLICATE_INVOICE_NUMBER'
          };
        }
      }

      const invoice = existing
        ? await prisma.invoice.update({ where: { id: existing.id }, data: invoiceRow })
        : await prisma.invoice.create({ data: invoiceRow });

      // Create treatments
      //
      // For each treatment we ALSO pre-create its `treatment_sessions` rows
      // (one per session slot, with date striped across [startDate, endDate]).
      // Previously the user had to go to the Sessions tab and click
      // "Initialize Sessions" manually per treatment — which they routinely
      // forgot, leading to the "0/N completed" phantom state. Auto-init on
      // save eliminates that step AND makes the upcoming "Today" view
      // useful immediately after a new invoice is created.
      for (const treatment of validatedData.treatments) {
        const created = await prisma.treatment.create({
          data: {
            invoiceId: invoice.id,
            name: treatment.name,
            duration: treatment.duration || '',
            sessions: treatment.sessions,
            startDate: new Date(treatment.startDate),
            endDate: new Date(treatment.endDate),
            amount: treatment.amount,
            syncStatus: 'PENDING',
            lastSyncAt: null
          }
        });

        const start = new Date(treatment.startDate);
        const end = new Date(treatment.endDate);
        const spanDays = Math.max(0, Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)));
        const stepDays = treatment.sessions > 1 && spanDays > 0
          ? Math.floor(spanDays / (treatment.sessions - 1))
          : 0;
        for (let i = 0; i < treatment.sessions; i++) {
          const slotDate = new Date(start);
          slotDate.setDate(slotDate.getDate() + stepDays * i);
          await prisma.treatmentSession.create({
            data: {
              treatmentId: created.id,
              sessionNumber: i + 1,
              date: slotDate,
              attended: 0,
              cancelled: 0,
              noShow: 0,
              isHoliday: 0,
              painBefore: null,
              painAfter: null,
              notes: '',
              exercisesPerformed: '',
              syncStatus: 'PENDING',
              lastSyncAt: null
            }
          });
        }
      }

      clearCache('invoices');
      return { success: true, invoiceId: invoice.id };
    } catch (error) {
      logError('Save invoice', error);
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('load-invoices', async (_event, options?: { page?: number; pageSize?: number }) => {
    try {
      const cacheKey = `invoices:${options?.page || 0}:${options?.pageSize || 0}`;
      const cached = getCached(cacheKey);
      if (cached) return cached;
      if (!prisma) {
        throw new Error('Prisma not initialized');
      }

      const page = options?.page && options.page > 0 ? options.page : undefined;
      const pageSize = options?.pageSize && options.pageSize > 0 ? options.pageSize : undefined;

      const invoices = await prisma.invoice.findMany({
        include: {
          patient: true,
          treatments: true
        },
        orderBy: {
          createdAt: 'desc'
        },
        ...(page !== undefined && pageSize !== undefined
          ? { skip: (page - 1) * pageSize, take: pageSize }
          : {}),
      });

      const total = await prisma.invoice.count();

      const formattedInvoices = invoices.map(invoice => ({
        id: invoice.id,
        patientId: invoice.patientId,
        invoiceNumber: invoice.invoiceNumber,
        date: invoice.date.toISOString().split('T')[0],
        patient: {
          id: invoice.patient.id,
          firstName: invoice.patient.firstName,
          lastName: invoice.patient.lastName,
          age: invoice.patient.age,
          gender: invoice.patient.gender,
          phone: invoice.patient.phone,
          uhid: invoice.patient.uhid,
          syncStatus: invoice.patient.syncStatus,
          cloudId: invoice.patient.cloudId
        },
        diagnosis: invoice.diagnosis,
        notes: invoice.notes,
        paymentMethod: invoice.paymentMethod,
        TransactionId: invoice.TransactionId,
        treatments: invoice.treatments.map(t => ({
          id: t.id,
          name: t.name,
          duration: t.duration,
          sessions: t.sessions,
          startDate: t.startDate.toISOString().split('T')[0],
          endDate: t.endDate.toISOString().split('T')[0],
          amount: t.amount
        })),
        total: invoice.total,
        discount: invoice.discount ?? 0,
        discountType: invoice.discountType || 'amount',
        paymentStatus: invoice.paymentStatus,
        amountPaid: invoice.amountPaid,
        syncStatus: invoice.syncStatus,
        cloudId: invoice.cloudId,
        lastSyncAt: invoice.lastSyncAt
      }));

      const result = {
        success: true as const,
        invoices: formattedInvoices,
        total,
        page: page ?? 1,
        pageSize: pageSize ?? total,
        totalPages: pageSize ? Math.ceil(total / pageSize) : 1,
      };
      setCache(cacheKey, result);
      return result;
    } catch (error) {
      logError('Load invoices', error);
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('get-invoice', async (_event, invoiceId: number) => {
    try {
      if (!prisma) {
        throw new Error('Prisma not initialized');
      }

      const invoice = await prisma.invoice.findUnique({
        where: { id: invoiceId },
        include: { patient: true, treatments: true }
      });

      if (!invoice) {
        return { success: false, error: 'Invoice not found' };
      }

      return {
        success: true,
        invoice: {
          id: invoice.id,
          patientId: invoice.patientId,
          invoiceNumber: invoice.invoiceNumber,
          date: invoice.date.toISOString().split('T')[0],
          patient: {
            id: invoice.patient.id,
            firstName: invoice.patient.firstName,
            lastName: invoice.patient.lastName,
            age: invoice.patient.age,
            gender: invoice.patient.gender,
            phone: invoice.patient.phone,
            uhid: invoice.patient.uhid,
            syncStatus: invoice.patient.syncStatus,
            cloudId: invoice.patient.cloudId
          },
          diagnosis: invoice.diagnosis,
          notes: invoice.notes,
          paymentMethod: invoice.paymentMethod,
          total: invoice.total,
          discount: invoice.discount ?? 0,
          discountType: invoice.discountType || 'amount',
          amountPaid: invoice.amountPaid,
          paymentStatus: invoice.paymentStatus,
          syncStatus: invoice.syncStatus,
          cloudId: invoice.cloudId,
          lastSyncAt: invoice.lastSyncAt,
          treatments: invoice.treatments.map(t => ({
            id: t.id,
            name: t.name,
            duration: t.duration,
            sessions: t.sessions,
            startDate: t.startDate.toISOString().split('T')[0],
            endDate: t.endDate.toISOString().split('T')[0],
            amount: t.amount
          }))
        }
      };
    } catch (error) {
      logError('Get invoice', error);
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('update-invoice', async (_event, invoiceId: number, invoiceData: any) => {
    try {
      if (!prisma) {
        throw new Error('Prisma not initialized');
      }

      const existing = await prisma.invoice.findUnique({
        where: { id: invoiceId },
        select: { id: true, patientId: true, syncStatus: true }
      });

      if (!existing) {
        return { success: false, error: 'Invoice not found' };
      }

      // Safety: avoid mutating invoices that are already synced.
      if (existing.syncStatus === 'SYNCED') {
        return { success: false, error: 'This invoice is already synced. Please duplicate/reissue instead of editing.' };
      }

      const validation = validateData(InvoiceDataSchema, invoiceData);
      if (!validation.success) {
        return {
          success: false,
          error: `Validation failed: ${validation.errors.join(', ')}`
        };
      }

      const validatedData = validation.data;
      const uhid = normalizeUhid(validatedData.patient.uhid);
      const phone = normalizePhone(validatedData.patient.phone);

      const totalAmount = typeof validatedData.total === 'string'
        ? parseFloat(validatedData.total)
        : validatedData.total;
      const discountAmount = typeof validatedData.discount === 'string'
        ? parseFloat(validatedData.discount) || 0
        : (validatedData.discount ?? 0);

      // === Normalize paymentStatus + amountPaid ===
      // (Same logic as save-invoice — see comment there. Ensures the saved
      // row is internally consistent regardless of UI dropdown timing.)
      const userAmountPaid = Number(validatedData.amountPaid ?? 0);
      const userStatus = validatedData.paymentStatus;
      let paymentStatus: 'paid' | 'partial' | 'unpaid';
      let amountPaid: number;

      if (userStatus === 'paid' || (userAmountPaid > 0 && userAmountPaid >= totalAmount)) {
        paymentStatus = 'paid';
        amountPaid = totalAmount;
      } else if (userStatus === 'unpaid' || userStatus === 'overdue' || userAmountPaid <= 0) {
        paymentStatus = 'unpaid';
        amountPaid = 0;
      } else if (userStatus === 'partial' || userAmountPaid > 0) {
        paymentStatus = 'partial';
        amountPaid = Math.min(userAmountPaid, totalAmount);
      } else {
        paymentStatus = 'unpaid';
        amountPaid = 0;
      }

      await prisma.$transaction(async (tx) => {
        // Update patient info (associated with this invoice)
        await tx.patient.update({
          where: { id: existing.patientId },
          data: {
            firstName: validatedData.patient.firstName,
            lastName: validatedData.patient.lastName,
            age: validatedData.patient.age,
            gender: validatedData.patient.gender,
            phone: phone || validatedData.patient.phone,
            ...(uhid ? { uhid } : {}),
            syncStatus: 'PENDING'
          }
        });

        // Update invoice
        await tx.invoice.update({
          where: { id: existing.id },
          data: {
            invoiceNumber: validatedData.invoiceNumber,
            date: new Date(validatedData.date),
            diagnosis: validatedData.diagnosis || '',
            notes: validatedData.notes || '',
            paymentMethod: validatedData.paymentMethod || 'Cash',
            TransactionId: validatedData.TransactionId || null,
            total: totalAmount,
            discount: discountAmount,
            discountType: validatedData.discountType || 'amount',
            paymentStatus,
            amountPaid,
            syncStatus: 'PENDING',
            lastSyncAt: null
          }
        });

        // Replace treatments
        // Explicitly delete treatment_sessions first so the cascade is
        // deterministic inside the transaction (some Postgres adapter
        // configs don't fire onDelete:Cascade inside the same tx — this is
        // bug D14 from the audit). Then delete treatments. Then recreate
        // both, with session slots pre-initialized (see save-invoice for the
        // same rationale — eliminates the "0/N completed" phantom state).
        await tx.treatmentSession.deleteMany({
          where: { treatment: { invoiceId: existing.id } }
        });
        await tx.treatment.deleteMany({ where: { invoiceId: existing.id } });
        for (const treatment of validatedData.treatments) {
          const created = await tx.treatment.create({
            data: {
              invoiceId: existing.id,
              name: treatment.name,
              duration: treatment.duration || '',
              sessions: treatment.sessions,
              startDate: new Date(treatment.startDate),
              endDate: new Date(treatment.endDate),
              amount: treatment.amount,
              syncStatus: 'PENDING',
              lastSyncAt: null
            }
          });

          const start = new Date(treatment.startDate);
          const end = new Date(treatment.endDate);
          const spanDays = Math.max(0, Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)));
          const stepDays = treatment.sessions > 1 && spanDays > 0
            ? Math.floor(spanDays / (treatment.sessions - 1))
            : 0;
          for (let i = 0; i < treatment.sessions; i++) {
            const slotDate = new Date(start);
            slotDate.setDate(slotDate.getDate() + stepDays * i);
            await tx.treatmentSession.create({
              data: {
                treatmentId: created.id,
                sessionNumber: i + 1,
                date: slotDate,
                attended: 0,
                cancelled: 0,
                noShow: 0,
                isHoliday: 0,
                painBefore: null,
                painAfter: null,
                notes: '',
                exercisesPerformed: '',
                syncStatus: 'PENDING',
                lastSyncAt: null
              }
            });
          }
        }
      });

      clearCache('invoices');
      return { success: true, invoiceId };
    } catch (error) {
      logError('Update invoice', error);
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('delete-invoice', async (_event, invoiceId: number, target: 'local' | 'cloud' | 'both') => {
    try {
      if (!prisma) {
        throw new Error('Prisma not initialized');
      }

      const result = { local: false, cloud: false, errors: [] as string[] };
      const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });

      if (!invoice) {
        return { success: false, error: 'Invoice not found locally' };
      }

      // 1. Delete from Cloud
      if (target === 'cloud' || target === 'both') {
        try {
          if (invoice.cloudId) {
            await axios.delete(`${backendUrl}/api/invoices/${invoice.cloudId}`);
            result.cloud = true;
          } else {
            throw new Error('Invoice not synced to cloud (no Cloud ID)');
          }
        } catch (e: any) {
          const status = e?.response?.status;
          const msg = e?.response?.data?.message || e?.response?.data?.error || e?.message || 'Cloud delete failed';
          logger.error('invoices', 'Cloud delete failed', { error: msg, status, invoiceId: invoice.id });
          result.errors.push(`Cloud${status ? ` (${status})` : ''}: ${msg}`);
        }
      }

      // 2. Delete from Local
      if (target === 'local' || target === 'both') {
        try {
          if (target === 'both' && !result.cloud) {
             throw new Error('Skipped local delete because cloud delete failed');
          }
          await prisma.$transaction(async (tx) => {
            await tx.treatment.deleteMany({ where: { invoiceId: invoice.id } });
            await tx.invoice.delete({ where: { id: invoice.id } });

            // If this was the patient's last invoice, delete the orphaned patient
            const patientId = invoice.patientId;
            const remainingInvoices = await tx.invoice.count({ where: { patientId } });
            if (remainingInvoices === 0) {
              await tx.patient.delete({ where: { id: patientId } });
            }
          });
          result.local = true;
        } catch (e: any) {
          logger.error('invoices', 'Local delete failed', { error: e?.message ?? String(e), invoiceId: invoice.id });
          result.errors.push(`Local: ${e.message}`);
        }
      }

      const success = target === 'local'
        ? result.local
        : target === 'cloud'
          ? result.cloud
          : (result.local && result.cloud);

      return { success, ...result, error: result.errors.length ? result.errors.join(' | ') : undefined };
    } catch (error) {
      logError('Delete invoice', error);
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('get-next-invoice-number', async (_event, patientData?: { id?: number; cloudId?: number }) => {
    try {
      const minimumInvoiceNumber = 401;
      let backendNextNumber = 0;
      let backendAvailable = false;
      let backendAttempted = false;
      let checkedUrl: string | undefined;
      let backendErrorStatus: number | undefined;
      let backendErrorMessage: string | undefined;

      // 1. Try to fetch from backend with patient context
      try {
        // Backend expects `patientId` (its own DB id).
        // In our local DB, `cloudId` maps to backend Patient.id.
        // Do NOT send local sqlite `id` to backend.
        const backendPatientId = patientData?.cloudId;

        if (backendPatientId) {
          backendAttempted = true;
          const query = new URLSearchParams({ patientId: backendPatientId.toString() });
          const url = `${backendUrl}/api/invoices/next-number?${query.toString()}`;
          checkedUrl = url;

          const response = await axios.get(url, {
            timeout: 3000 // Short timeout to not block UI
          });

          if (response.data?.success && response.data?.invoiceNumber != null) {
            const raw = String(response.data.invoiceNumber);
            const match = raw.match(/(\d+)$/);
            if (match) {
              backendNextNumber = parseInt(match[1], 10);
              backendAvailable = true;
            }
          }
        }
      } catch (e) {
        const anyErr: any = e;
        backendErrorStatus = anyErr?.response?.status;
        backendErrorMessage =
          anyErr?.response?.data?.message ||
          anyErr?.response?.data?.error ||
          anyErr?.message ||
          'Backend request failed';

        const msg = backendErrorStatus === 429
          ? `Rate limited (${checkedUrl || backendUrl}): ${backendErrorMessage}`
          : (checkedUrl
              ? `Backend unavailable (${checkedUrl}); checking local only`
              : 'Backend unavailable; checking local only');

        logWarning('Invoice number', msg);
      }

      // 2. Check Local Database - GLOBAL max invoice number.
      // The local SQLite schema enforces `invoice_number UNIQUE` globally (not
      // per-patient like the cloud's @@unique([patientId, invoiceNumber])).
      // If we picked the next number per-patient we'd assign the same number
      // (e.g. 0401) to two different patients, and either the local save
      // handler's dedup-by-invoiceNumber would clobber the first patient's
      // invoice, or sync would keep tripping over the local UNIQUE constraint.
      // Always compute the next number from the GLOBAL max.
      if (!prisma) {
        throw new Error('Prisma not initialized');
      }

      // patientId still resolves for the "backend" leg (the backend endpoint
      // is per-patient) but it no longer gates the local query.
      let localPatientId: number | undefined = patientData?.id;
      if (!localPatientId && patientData?.cloudId) {
        const localPatient = await prisma.patient.findFirst({
          where: { cloudId: patientData.cloudId },
          select: { id: true }
        });
        localPatientId = localPatient?.id;
      }
      void localPatientId; // resolved for completeness; local query is global

      // Get the highest invoice number across ALL patients so the next number
      // is guaranteed unique locally (and hence won't clash on cloud either).
      const lastRows = await prisma.$queryRawUnsafe<{ invoice_number: string }[]>(
        `SELECT invoice_number FROM invoices
           ORDER BY CAST(invoice_number AS INTEGER) DESC
           LIMIT 1`
      );
      const lastInvoice = lastRows[0] ? { invoiceNumber: lastRows[0].invoice_number } : null;

      let localMax = 0;
      if (lastInvoice && lastInvoice.invoiceNumber) {
        const match = lastInvoice.invoiceNumber.match(/^\s*(\d+)/);
        if (match) {
          localMax = parseInt(match[1], 10);
        }
      }

      // 3. Determine actual next number
      const nextNumVal = Math.max(backendNextNumber, localMax + 1, minimumInvoiceNumber);
      const nextNumber = nextNumVal.toString().padStart(4, '0');

      const minIsDriving = nextNumVal === minimumInvoiceNumber && backendNextNumber < minimumInvoiceNumber && localMax + 1 < minimumInvoiceNumber;
      const source = !backendAttempted
        ? (minIsDriving ? 'minimum' : 'local-only')
        : !backendAvailable
          ? (minIsDriving ? 'minimum' : 'backend-unavailable-local')
          : (nextNumVal === backendNextNumber ? 'backend' : 'local-conflict-resolved');

      return {
        success: true,
        invoiceNumber: nextNumber,
        source,
        patientId: patientData?.id,
        backendUrl,
        checkedUrl,
        backendErrorStatus,
        backendErrorMessage
      };

    } catch (error) {
      logError('Invoice number', error);
      // Fallback
      return {
        success: false,
        error: String(error),
        invoiceNumber: '0401',
        source: 'fallback'
      };
    }
  });

  ipcMain.handle('record-payment', async (_event, invoiceId: number, amount: number, method?: string) => {
    try {
      if (!prisma) throw new Error('Prisma not initialized');

      const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });
      if (!invoice) return { success: false, error: 'Invoice not found' };

      const newAmountPaid = Math.min(invoice.amountPaid + amount, invoice.total);
      const newStatus = newAmountPaid >= invoice.total ? 'paid' : newAmountPaid > 0 ? 'partial' : 'unpaid';

      await prisma.invoice.update({
        where: { id: invoiceId },
        data: {
          amountPaid: newAmountPaid,
          paymentStatus: newStatus,
          paymentMethod: method || invoice.paymentMethod,
          syncStatus: 'PENDING',
        },
      });

      clearCache('invoices');
      return { success: true, amountPaid: newAmountPaid, paymentStatus: newStatus };
    } catch (error) {
      logError('Record payment', error);
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('get-billing-summary', async () => {
    try {
      if (!prisma) throw new Error('Prisma not initialized');

      const today = new Date().toISOString().split('T')[0];
      const allInvoices = await prisma.invoice.findMany({
        include: { patient: true, treatments: true },
        orderBy: { createdAt: 'desc' },
      });

      // Compute corrected payment status in-memory only (no DB writes during reads).
      // Rules (defensive — never trust a stored `paid` flag that contradicts the
      // amounts; that's how stale cloud data shows an invoice as "paid" with
      // amount_paid=0):
      //   1. amountDue > 0 AND date < today           -> overdue
      //   2. amount_paid >= total AND total > 0      -> paid (the only true "paid")
      //   3. amount_paid > 0                          -> partial (regardless of stored status)
      //   4. amount_paid == 0 AND stored == 'paid'    -> partial (suspect — flag for review)
      //                                                  (billing shows "Partial", not "Paid")
      //   5. otherwise                               -> stored status if known, else unpaid
      const withCorrectedStatus = allInvoices.map(inv => {
        const amountDue = inv.total - inv.amountPaid;
        const isOverdue = amountDue > 0 && new Date(inv.date).toISOString().split('T')[0] < today;
        const stored = ['paid', 'partial', 'unpaid'].includes(inv.paymentStatus)
          ? (inv.paymentStatus as 'paid' | 'partial' | 'unpaid')
          : null;
        let correctStatus: 'overdue' | 'paid' | 'partial' | 'unpaid';
        if (isOverdue) {
          correctStatus = 'overdue';
        } else if (inv.total > 0 && inv.amountPaid >= inv.total) {
          // fully covered by amount received → paid
          correctStatus = 'paid';
        } else if (inv.amountPaid > 0) {
          // some money in, but not full → partial
          correctStatus = 'partial';
        } else if (stored === 'paid') {
          // Stored as paid but no money recorded — broken data cloud-sourced
          // from somewhere. Treat as partial so the row keeps showing the
          // "Record Payment" button and the user can reconcile.
          correctStatus = 'partial';
        } else if (stored === 'partial') {
          correctStatus = 'partial';
        } else {
          correctStatus = 'unpaid';
        }
        return { ...inv, paymentStatus: correctStatus };
      });

      const overdueInvoices = withCorrectedStatus.filter(
        i => (i.paymentStatus === 'unpaid' || i.paymentStatus === 'partial' || i.paymentStatus === 'overdue')
          && new Date(i.date).toISOString().split('T')[0] < today
          && (i.total - i.amountPaid) > 0
      );

      const formatted = withCorrectedStatus.map(inv => ({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        date: inv.date,
        total: inv.total,
        amountPaid: inv.amountPaid,
        paymentStatus: inv.paymentStatus,
        paymentMethod: inv.paymentMethod,
        patientName: `${inv.patient.firstName} ${inv.patient.lastName}`,
      }));

      const totalOutstanding = overdueInvoices.reduce((s, i) => s + (i.total - i.amountPaid), 0);

      return {
        success: true,
        totalOutstanding,
        overdueCount: overdueInvoices.length,
        totalCollected: withCorrectedStatus.filter(i => i.paymentStatus === 'paid').reduce((s, i) => s + i.total, 0),
        overdueInvoices: formatted.filter(i => i.paymentStatus === 'overdue' || (i.paymentStatus !== 'paid' && new Date(i.date).toISOString().split('T')[0] < today)),
        invoices: formatted,
      };
    } catch (error) {
      logError('Get billing summary', error);
      return { success: false, error: String(error) };
    }
  });
}
