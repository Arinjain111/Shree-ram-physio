import { Request, Response } from 'express';
import prisma from '../lib/prisma';
import { ApiError } from '../middleware/errorHandler';
import { CreateInvoiceRequestSchema, TreatmentSchema, validateOrThrow, type CreateInvoiceRequest, type TreatmentInput } from '../schemas/validation.schema';
import { parsePagination } from '../utils/pagination';

// Get next available invoice number.
// IMPORTANT: we check the GLOBAL max across all patients, not just this
// patient, because the local SQLite schema enforces `invoice_number UNIQUE`
// (globally). If we picked the next number per-patient, two different patients
// could both be assigned e.g. 0401, and the local save would either overwrite
// the wrong patient's row or trip the local UNIQUE constraint — surfacing to
// the user as "duplicate invoice number, deleting it now".
export const getNextInvoiceNumber = async (req: Request, res: Response) => {
  const { patientId } = req.query as { patientId?: number | string };

  if (!patientId) {
    throw new ApiError(400, 'patientId is required');
  }

  // Use transaction to ensure atomicity and prevent race conditions
  const nextNumber = await prisma.$transaction(async (tx) => {
    const resolvedPatientId = parseInt(patientId as string, 10);
    if (Number.isNaN(resolvedPatientId)) {
      throw new ApiError(400, 'Invalid patientId', { code: 'INVALID_PATIENT_ID' });
    }

    // Get the highest numeric invoice number across ALL patients so the next
    // number is guaranteed unique globally (and hence acceptable to the local
    // SQLite `invoice_number UNIQUE` constraint).
    const lastInvoices = await tx.invoice.findMany({
      orderBy: { invoiceNumber: 'desc' },
      select: { invoiceNumber: true },
      take: 200,
    });

    let maxNum = 0;
    for (const inv of lastInvoices) {
      if (!inv.invoiceNumber) continue;
      const match = inv.invoiceNumber.match(/(\d+)$/);
      if (match && match[1]) {
        const n = parseInt(match[1], 10);
        if (!Number.isNaN(n) && n > maxNum) maxNum = n;
      }
    }

    // Generate next number with padding
    const nextNum = (maxNum + 1).toString().padStart(4, '0');
    return nextNum;
  });

  res.json({
    success: true,
    invoiceNumber: nextNumber
  });
};

// Get all invoices
export const getAllInvoices = async (req: Request, res: Response) => {
  const pagination = parsePagination(req);

  const [invoices, total] = await Promise.all([
    prisma.invoice.findMany({
      orderBy: { createdAt: 'desc' },
      include: { patient: true, treatments: true },
      ...(pagination ? { skip: pagination.skip, take: pagination.take } : {}),
    }),
    prisma.invoice.count(),
  ]);

  res.json({
    success: true,
    invoices,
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

// Get invoice by ID
export const getInvoiceById = async (req: Request, res: Response) => {
  const { id } = req.params;

  const invoiceId = parseInt(id as string, 10);
  if (Number.isNaN(invoiceId)) {
    throw new ApiError(400, 'Invalid invoice ID', { code: 'INVALID_INVOICE_ID' });
  }

  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      patient: true,
      treatments: true
    }
  });

  if (!invoice) {
    throw new ApiError(404, 'Invoice not found', { code: 'INVOICE_NOT_FOUND' });
  }

  res.json({
    success: true,
    invoice
  });
};

// Get invoices by patient ID
export const getInvoicesByPatient = async (req: Request, res: Response) => {
  const { patientId } = req.params;

  const numericPatientId = parseInt(patientId as string, 10);
  if (Number.isNaN(numericPatientId)) {
    throw new ApiError(400, 'Invalid patient ID', { code: 'INVALID_PATIENT_ID' });
  }

  const invoices = await prisma.invoice.findMany({
    where: { patientId: numericPatientId },
    orderBy: {
      createdAt: 'desc'
    },
    include: {
      patient: true,
      treatments: true
    }
  });

  res.json({
    success: true,
    invoices
  });
};

// Create invoice with treatments
export const createInvoice = async (req: Request, res: Response) => {
  // Validate request body using shared Zod schema
  const { invoiceNumber, patientId, date, diagnosis, notes, paymentMethod, TransactionId, total, discount, discountType, paymentStatus, amountPaid, treatments } = validateOrThrow<CreateInvoiceRequest>(
    CreateInvoiceRequestSchema,
    req.body
  );

  // Check if patient exists
  const patient = await prisma.patient.findUnique({
    where: { id: patientId }
  });

  if (!patient) {
    throw new ApiError(404, 'Patient not found', { code: 'PATIENT_NOT_FOUND' });
  }

  // Wrap uniqueness check + create in a transaction to prevent race conditions
  const invoice = await prisma.$transaction(async (tx) => {
    // Check if invoice number already exists for this patient (inside transaction)
    const existingInvoice = await tx.invoice.findUnique({
      where: { patientId_invoiceNumber: { patientId, invoiceNumber } }
    });

    if (existingInvoice) {
      throw new ApiError(409, 'Invoice with this number already exists', { code: 'DUPLICATE_INVOICE_NUMBER' });
    }

    return tx.invoice.create({
      data: {
        invoiceNumber,
        patientId,
        date,
        diagnosis: diagnosis || '',
        notes: notes || '',
        paymentMethod: paymentMethod || 'Cash',
        TransactionId: TransactionId || null,
        total,
        discount: discount ?? 0,
        discountType: discountType || 'amount',
        paymentStatus: paymentStatus || 'unpaid',
        amountPaid: amountPaid ?? 0,
        ...(treatments && treatments.length > 0
          ? {
              treatments: {
                create: treatments.map((t) => ({
                  name: t.name,
                  duration: t.duration || '',
                  sessions: t.sessions,
                  startDate: t.startDate,
                  endDate: t.endDate,
                  amount: t.amount,
                })),
              },
            }
          : {}),
      },
      include: {
        patient: true,
        treatments: true,
      },
    });
  });

  res.status(201).json({
    success: true,
    invoice,
  });
};

// Update invoice
export const updateInvoice = async (req: Request, res: Response) => {
  const { id } = req.params;
  const { invoiceNumber, patientId, date, diagnosis, notes, paymentMethod, TransactionId, total, discount, discountType, paymentStatus, amountPaid, treatments } = req.body;

  const invoiceId = parseInt(id as string, 10);
  if (Number.isNaN(invoiceId)) {
    throw new ApiError(400, 'Invalid invoice ID', { code: 'INVALID_INVOICE_ID' });
  }

  // Check if invoice exists
  const existingInvoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { treatments: true },
  });

  if (!existingInvoice) {
    throw new ApiError(404, 'Invoice not found', { code: 'INVOICE_NOT_FOUND' });
  }

  // If invoice number is being changed, check for conflicts
  if (invoiceNumber && invoiceNumber !== existingInvoice.invoiceNumber) {
    const numberConflict = await prisma.invoice.findUnique({
      where: { patientId_invoiceNumber: { patientId: existingInvoice.patientId, invoiceNumber } },
    });

    if (numberConflict) {
      throw new ApiError(409, 'Another invoice with this number already exists', { code: 'DUPLICATE_INVOICE_NUMBER' });
    }
  }

  // Update invoice and treatments in a transaction
  const invoice = await prisma.$transaction(async (tx) => {
    // Update invoice
    await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        ...(invoiceNumber !== undefined && { invoiceNumber }),
        ...(patientId !== undefined && { patientId: Number(patientId) }),
        ...(date !== undefined && { date }),
        ...(diagnosis !== undefined && { diagnosis }),
        ...(notes !== undefined && { notes }),
        ...(paymentMethod !== undefined && { paymentMethod }),
        ...(TransactionId !== undefined && { TransactionId }),
        ...(total !== undefined && { total: Number(total) }),
        ...(discount !== undefined && { discount: Number(discount) }),
        ...(discountType !== undefined && { discountType }),
        ...(paymentStatus !== undefined && { paymentStatus }),
        ...(amountPaid !== undefined && { amountPaid: Number(amountPaid) }),
      },
    });

    // If treatments are provided, validate and replace them
    if (treatments) {
      const validatedTreatments = treatments.map((t: unknown) => TreatmentSchema.parse(t));

      // Explicitly delete child treatment_sessions BEFORE deleting treatments.
      // Some Postgres adapters don't fire `onDelete: Cascade` inside the
      // same transaction as the parent deleteMany — without this, the old
      // session rows would orphan and re-appear on the next cloud sync
      // (Audit bug D14).
      await tx.treatmentSession.deleteMany({
        where: { treatment: { invoiceId } },
      });

      // Delete existing treatments
      await tx.treatment.deleteMany({
        where: { invoiceId },
      });

      // Create new treatments
      if (validatedTreatments.length > 0) {
        await tx.treatment.createMany({
          data: validatedTreatments.map((t: TreatmentInput) => ({
            invoiceId,
            name: t.name,
            duration: t.duration || '',
            sessions: Number(t.sessions),
            startDate: t.startDate,
            endDate: t.endDate,
            amount: Number(t.amount),
          })),
        });
      }
    }

    // Return updated invoice with relations
    return tx.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        patient: true,
        treatments: true,
      },
    });
  });

  res.json({
    success: true,
    invoice,
  });
};

// Delete invoice
export const deleteInvoice = async (req: Request, res: Response) => {
  const { id } = req.params;

  const invoiceId = parseInt(id as string, 10);
  if (Number.isNaN(invoiceId)) {
    throw new ApiError(400, 'Invalid invoice ID', { code: 'INVALID_INVOICE_ID' });
  }

  // Delete invoice and associated treatments (cascade) in one query
  let deletedInvoice: { patientId: number };
  try {
    deletedInvoice = await prisma.invoice.delete({
      where: { id: invoiceId },
      select: { patientId: true },
    });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === 'P2025') {
      throw new ApiError(404, 'Invoice not found', { code: 'INVOICE_NOT_FOUND' });
    }
    throw e;
  }

  const patientId = deletedInvoice.patientId;

  // If this was the patient's last invoice, delete the orphaned patient record
  const remainingInvoices = await prisma.invoice.count({
    where: { patientId },
  });

  if (remainingInvoices === 0) {
    await prisma.patient.delete({
      where: { id: patientId },
    });
  }

  res.json({
    success: true,
    message: 'Invoice deleted successfully',
  });
};
