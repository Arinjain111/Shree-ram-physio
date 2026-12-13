import { Request, Response } from 'express';
import prisma from '../lib/prisma';
import { ApiError } from '../middleware/errorHandler';
import { parsePagination } from '../utils/pagination';

// Get all patients
export const getAllPatients = async (req: Request, res: Response) => {
  const pagination = parsePagination(req);

  const [patients, total] = await Promise.all([
    prisma.patient.findMany({
      orderBy: { createdAt: 'desc' },
      include: { invoices: { include: { treatments: true } } },
      ...(pagination ? { skip: pagination.skip, take: pagination.take } : {}),
    }),
    prisma.patient.count(),
  ]);

  res.json({
    success: true,
    patients,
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

// Get patient by ID
export const getPatientById = async (req: Request, res: Response) => {
  const { id } = req.params;

  if (!id) {
    throw new ApiError(400, 'Patient ID is required', { code: 'PATIENT_ID_REQUIRED' });
  }

  const patientId = parseInt(id, 10);
  if (Number.isNaN(patientId)) {
    throw new ApiError(400, 'Invalid patient ID', { code: 'INVALID_PATIENT_ID' });
  }

  const patient = await prisma.patient.findUnique({
    where: { id: patientId },
    include: {
      invoices: {
        include: {
          treatments: true,
        },
      },
    },
  });

  if (!patient) {
    throw new ApiError(404, 'Patient not found', { code: 'PATIENT_NOT_FOUND' });
  }

  res.json({
    success: true,
    patient,
  });
};

// Search patients
export const searchPatients = async (req: Request, res: Response) => {
  const { query } = req.query;

  if (!query || typeof query !== 'string') {
    throw new ApiError(400, 'Search query is required', { code: 'SEARCH_QUERY_REQUIRED' });
  }

  if (query.length > 100) {
    throw new ApiError(400, 'Search query must be 100 characters or less', { code: 'SEARCH_QUERY_TOO_LONG' });
  }

  const patients = await prisma.patient.findMany({
    where: {
      OR: [
        { firstName: { contains: query, mode: 'insensitive' } },
        { lastName: { contains: query, mode: 'insensitive' } },
        { uhid: { contains: query, mode: 'insensitive' } },
        { phone: { contains: query, mode: 'insensitive' } },
      ],
    },
    orderBy: {
      createdAt: 'desc',
    },
  });

  res.json({
    success: true,
    patients,
  });
};

// Create patient
export const createPatient = async (req: Request, res: Response) => {
  const { first_name, last_name, age, gender, phone, uhid } = req.body;

  const normalizedUhid = typeof uhid === 'string' ? uhid.trim() : undefined;
  const effectiveUhid = normalizedUhid ? normalizedUhid : undefined;

  // Basic validation for incoming form data
  if (!first_name || !last_name || !age || !gender || !phone) {
    throw new ApiError(400, 'Missing required fields', { code: 'MISSING_REQUIRED_FIELDS' });
  }

  const numericAge = parseInt(age, 10);
  if (Number.isNaN(numericAge) || numericAge < 0) {
    throw new ApiError(400, 'Age must be a valid non-negative number', { code: 'INVALID_AGE' });
  }

  // Check if UHID already exists (only when provided)
  if (effectiveUhid) {
    const existingPatient = await prisma.patient.findUnique({
      where: { uhid: effectiveUhid },
    });

    if (existingPatient) {
      throw new ApiError(409, 'Patient with this UHID already exists', { code: 'DUPLICATE_UHID' });
    }
  }

  const patient = await prisma.patient.create({
    data: {
      firstName: first_name,
      lastName: last_name,
      age: numericAge,
      gender,
      phone,
      ...(effectiveUhid ? { uhid: effectiveUhid } : {}),
    },
  });

  res.status(201).json({
    success: true,
    patient,
  });
};

// Update patient
export const updatePatient = async (req: Request, res: Response) => {
  const { id } = req.params;
  const { age, gender, phone, uhid } = req.body;

  const normalizedUhid = typeof uhid === 'string' ? uhid.trim() : undefined;
  const isUhidProvided = uhid !== undefined;
  const shouldClearUhid = isUhidProvided && normalizedUhid === '';
  const effectiveUhid = normalizedUhid ? normalizedUhid : undefined;

  if (!id) {
    throw new ApiError(400, 'Patient ID is required', { code: 'PATIENT_ID_REQUIRED' });
  }

  const patientId = parseInt(id, 10);
  if (Number.isNaN(patientId)) {
    throw new ApiError(400, 'Invalid patient ID');
  }

  // Check if patient exists
  const existingPatient = await prisma.patient.findUnique({
    where: { id: patientId },
  });

  if (!existingPatient) {
    throw new ApiError(404, 'Patient not found', { code: 'PATIENT_NOT_FOUND' });
  }

  // If UHID is being changed, check for conflicts (only if setting a non-empty value)
  if (effectiveUhid && effectiveUhid !== existingPatient.uhid) {
    const uhidConflict = await prisma.patient.findUnique({
      where: { uhid: effectiveUhid },
    });

    if (uhidConflict) {
      throw new ApiError(409, 'Another patient with this UHID already exists', { code: 'DUPLICATE_UHID' });
    }
  }

  const updateData: Record<string, unknown> = {};
  if (age !== undefined) {
    const numericAge = parseInt(age, 10);
    if (Number.isNaN(numericAge) || numericAge < 0) {
      throw new ApiError(400, 'Age must be a valid non-negative number', { code: 'INVALID_AGE' });
    }
    updateData.age = numericAge;
  }
  if (gender) updateData.gender = gender;
  if (phone) updateData.phone = phone;
  if (effectiveUhid) updateData.uhid = effectiveUhid;
  if (shouldClearUhid) updateData.uhid = null;

  const patient = await prisma.patient.update({
    where: { id: patientId },
    data: updateData,
  });

  res.json({
    success: true,
    patient,
  });
};

// Delete patient
export const deletePatient = async (req: Request, res: Response) => {
  const { id } = req.params;

  if (!id) {
    throw new ApiError(400, 'Patient ID is required', { code: 'PATIENT_ID_REQUIRED' });
  }

  const patientId = parseInt(id, 10);
  if (Number.isNaN(patientId)) {
    throw new ApiError(400, 'Invalid patient ID', { code: 'INVALID_PATIENT_ID' });
  }

  // Deleting a patient should delete all related invoices/treatments in cloud.
  // Prisma schema enforces cascade deletes via relations.
  try {
    await prisma.patient.delete({
      where: { id: patientId },
    });
  } catch (e: any) {
    // Prisma throws when record doesn't exist
    const code = e?.code;
    if (code === 'P2025') {
      throw new ApiError(404, 'Patient not found', { code: 'PATIENT_NOT_FOUND' });
    }
    throw e;
  }

  res.json({
    success: true,
    message: 'Patient deleted successfully',
  });
};
