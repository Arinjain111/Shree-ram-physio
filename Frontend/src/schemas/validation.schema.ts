/**
 * Frontend Zod Validation Schemas
 * Single source of truth for all data validation on frontend
 * These schemas validate data from user input and sync operations
 */

import { z } from 'zod';

// ============================================
// BASE SCHEMAS - Core data types
// ============================================

/**
 * Patient Schema - Validates patient data
 */
export const PatientSchema = z.object({
  id: z.number().int().positive().optional(), // Local ID
  firstName: z.string().min(1, 'First name is required').max(100),
  lastName: z.string().min(1, 'Last name is required').max(50),
  name: z.string().optional(), // Deprecated - for backward compatibility
  age: z.number().int().min(0, 'Age must be positive').max(150, 'Invalid age'),
  gender: z.enum(['Male', 'Female', 'Other']),
  phone: z.union([z.string().max(15), z.literal('')]),
  uhid: z.literal('').or(z.string().max(50)),
  // Sync fields
  cloudId: z.number().int().positive().optional(),
  syncStatus: z.enum(['PENDING', 'SYNCED', 'CONFLICT']).default('PENDING'),
  lastSyncAt: z.date().optional().or(z.string().datetime().optional()),
  createdAt: z.date().optional().or(z.string().datetime().optional()),
  updatedAt: z.date().optional().or(z.string().datetime().optional()),
});

export type Patient = z.infer<typeof PatientSchema>;

/**
 * Patient Form Schema - For user input validation
 */
export const PatientFormSchema = z.object({
  id: z.number().int().nullish(),
  cloudId: z.number().int().nullish(),
  firstName: z.string()
    .min(1, 'First name is required')
    .max(100, 'First name must be less than 100 characters')
    .regex(/^[a-zA-Z\s'-]+$/, 'First name can only contain letters, spaces, hyphens, and apostrophes')
    .refine(val => !/\d/.test(val), 'First name cannot contain numbers')
    .refine(val => !/[eE][+-]?\d+/.test(val), 'First name cannot contain exponential notation'),
  lastName: z.string()
    .min(1, 'Last name is required')
    .max(50, 'Last name must be less than 50 characters')
    .regex(/^[a-zA-Z'-]+$/, 'Last name can only contain letters, hyphens, and apostrophes (no spaces)')
    .refine(val => !/\s/.test(val), 'Last name must be a single word (no spaces)')
    .refine(val => !/\d/.test(val), 'Last name cannot contain numbers')
    .refine(val => !/[eE][+-]?\d+/.test(val), 'Last name cannot contain exponential notation'),
  age: z.number()
    .int('Age must be a whole number')
    .min(0, 'Age must be positive')
    .max(100, 'Age cannot exceed 100 years')
    .refine(val => val.toString().length <= 3, 'Age must be maximum 3 digits'),
  gender: z.string().min(1, 'Gender is required'), // Keep as string to match old PatientInfo type
  phone: z.literal('').or(
    z.string()
      .length(10, 'Phone number must be exactly 10 digits')
      .regex(/^\d{10}$/, 'Phone number must contain only 10 digits'),
  ),
  uhid: z.literal('').or(
    z.string()
      .max(50, 'UHID must be less than 50 characters'),
  ),
});

export type PatientForm = z.infer<typeof PatientFormSchema>;

export const ValidDateStringSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
  .refine(val => {
    const maxDate = new Date(new Date().getTime() - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0]!;
    return val >= '2000-01-01' && val <= maxDate;
  }, { message: "Date must be between year 2000 and today's date" });

export const ValidFutureDateStringSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
  .refine(val => {
    return val >= '2000-01-01';
  }, { message: "Date must be year 2000 or later" });

/**
 * Invoice Schema - Validates invoice data
 */
export const InvoiceSchema = z.object({
  id: z.number().int().positive().nullish(),
  invoiceNumber: z.string()
    .regex(/^\d{4}$/, 'Invoice number must be 4 digits')
    .min(1, 'Invoice number is required'),
  patientId: z.number().int().positive(),
  date: ValidDateStringSchema,
  diagnosis: z.string().max(500).default(''),
  notes: z.string().max(1000).default(''),
  paymentMethod: z.enum(['Cash', 'Card', 'UPI', 'Online', 'Cheque']).default('Cash'),
  TransactionId: z.string().max(100).nullish(),
  total: z.number().min(0, 'Total must be positive'),
  discount: z.number().min(0, 'Discount cannot be negative').default(0),
  discountType: z.enum(['amount', 'percentage']).default('amount'),
  // Sync fields
  cloudId: z.number().int().positive().nullish(),
  syncStatus: z.enum(['PENDING', 'SYNCED', 'CONFLICT']).default('PENDING'),
  lastSyncAt: z.date().nullish().or(z.string().datetime().nullish()),
  createdAt: z.date().nullish().or(z.string().datetime().nullish()),
  updatedAt: z.date().nullish().or(z.string().datetime().nullish()),
});

export type Invoice = z.infer<typeof InvoiceSchema>;



/**
 * Treatment Schema - Validates treatment data
 */
export const TreatmentSchema = z.object({
  id: z.number().int().positive().optional(),
  invoiceId: z.number().int().positive(),
  name: z.string().min(1, 'Treatment name is required').max(200),
  duration: z.string().max(100).default(''),
  sessions: z.number().int().min(1, 'At least 1 session required'),
  startDate: ValidFutureDateStringSchema,
  endDate: ValidFutureDateStringSchema,
  amount: z.number().min(0, 'Amount must be positive'),
  // Sync fields
  cloudId: z.number().int().positive().optional(),
  syncStatus: z.enum(['PENDING', 'SYNCED', 'CONFLICT']).default('PENDING'),
  lastSyncAt: z.date().optional().or(z.string().datetime().optional()),
  createdAt: z.date().optional().or(z.string().datetime().optional()),
  updatedAt: z.date().optional().or(z.string().datetime().optional()),
});

export type Treatment = z.infer<typeof TreatmentSchema>;

/**
 * Treatment Form Schema - For user input
 */
export const TreatmentFormSchema = z.object({
  id: z.number().int().nullish(),
  cloudId: z.number().int().nullish(),
  name: z.string().min(1, 'Treatment name is required').max(200),
  duration: z.string().default(''), // Required string to match TreatmentItem
  sessions: z.number().int().min(1, 'At least 1 session required'),
  startDate: ValidFutureDateStringSchema,
  endDate: ValidFutureDateStringSchema,
  amount: z.number().min(0, 'Amount must be positive'),
  rate: z.number().nullish(), // Deprecated field for backward compatibility
});

export type TreatmentForm = z.infer<typeof TreatmentFormSchema>;

// ============================================
// COMPOSITE SCHEMAS - Combined data
// ============================================

/**
 * Invoice with Patient Schema - Invoice with nested patient data
 */
export const InvoiceWithPatientSchema = InvoiceSchema.extend({
  patient: PatientSchema,
  treatments: z.array(TreatmentSchema).optional(),
});

export type InvoiceWithPatient = z.infer<typeof InvoiceWithPatientSchema>;

/**
 * Complete Invoice Data Schema - For invoice generation
 */
export const InvoiceDataSchema = z.object({
  id: z.number().int().positive().nullable().optional(),
  cloudId: z.number().int().positive().nullable().optional(),
  invoiceNumber: z.string().min(1, 'Invoice number is required'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  patient: PatientFormSchema,
  treatments: z.array(TreatmentFormSchema).min(1, 'At least one treatment is required'),
  diagnosis: z.string().max(500).nullish(),
  notes: z.string().max(1000).default(''),
  paymentMethod: z.string().default('Cash'),
  TransactionId: z.string().max(100).nullish(),
  total: z.string(),
  discount: z.string().default('0'),
  discountType: z.enum(['amount', 'percentage']).default('amount'),
  paymentStatus: z.enum(['paid', 'partial', 'unpaid', 'overdue']).optional(),
  amountPaid: z.number().min(0).optional(),
  timestamp: z.string(),
});

export type InvoiceData = z.infer<typeof InvoiceDataSchema>;

// ============================================
// SYNC SCHEMAS - For sync operations
// ============================================

/**
 * Sync Payload Schema - Data sent to backend during sync
 */
export const SyncPayloadSchema = z.object({
  lastSyncTime: z.string().datetime().optional(),
  patients: z.array(
    PatientSchema.extend({
      updatedAt: z.string().datetime(),
    })
  ).optional(),
  invoices: z.array(
    InvoiceSchema.extend({
      patientCloudId: z.number().int().positive().nullish(),
      updatedAt: z.string().datetime(),
    })
  ).optional(),
  treatments: z.array(
    TreatmentSchema.extend({
      invoiceCloudId: z.number().int().positive().nullish(),
      updatedAt: z.string().datetime(),
    })
  ).optional(),
  inventoryItems: z.array(
    z.object({
      id: z.number().int().positive().optional(),
      cloudId: z.number().int().positive().nullish(),
      name: z.string().min(1).max(200),
      description: z.string().max(500).nullish(),
      stock: z.number().int().min(0),
      costPrice: z.number().min(0),
      sellingPrice: z.number().min(0),
      updatedAt: z.string().datetime(),
    })
  ).optional(),
  inventoryTransactions: z.array(
    z.object({
      id: z.number().int().positive().optional(),
      cloudId: z.number().int().positive().nullish(),
      itemCloudId: z.number().int().positive().nullish(),
      itemId: z.number().int().positive(),
      type: z.enum(['PURCHASE', 'SALE', 'ADJUSTMENT']),
      quantity: z.number().int().min(1),
      pricePerUnit: z.number().min(0),
      totalAmount: z.number().min(0),
      date: z.string(),
      notes: z.string().max(500).nullish(),
      updatedAt: z.string().datetime(),
    })
  ).optional(),
  // treatmentSessions is the session-log payload (attendance, pain scores,
  // holiday/leave rows). Added in v2.6.0 alongside the new `noShow` and
  // `isHoliday` columns — the wire payload was assembled manually in
  // prismaSyncEngine.ts before this schema entry existed, which meant
  // SyncPayloadSchema saw `treatmentSessions` as `unknown` for a release.
  // The sessionNumber = -1 sentinel is allowed (holiday/leave rows).
  treatmentSessions: z.array(
    z.object({
      id: z.number().int().positive().optional(),
      cloudId: z.number().int().positive().nullish(),
      treatmentCloudId: z.number().int().positive().nullish(),
      treatmentId: z.number().int().positive(),
      sessionNumber: z.number().int().min(-1),
      date: z.string().nullable().optional(),
      attended: z.number().int().min(0).max(1).default(0),
      painBefore: z.number().int().min(0).max(10).nullable().optional(),
      painAfter: z.number().int().min(0).max(10).nullable().optional(),
      notes: z.string().max(2000).nullable().optional(),
      exercisesPerformed: z.string().max(2000).nullable().optional(),
      progress: z.enum(['improving', 'stable', 'worsening']).nullable().optional(),
      cancelled: z.number().int().min(0).max(1).default(0),
      noShow: z.number().int().min(0).max(1).default(0),
      isHoliday: z.number().int().min(0).max(1).default(0),
      rescheduledDate: z.string().nullable().optional(),
      updatedAt: z.string().datetime(),
    })
  ).optional(),
});

export type SyncPayload = z.infer<typeof SyncPayloadSchema>;

/**
 * Sync Response Schema - Response from backend
 */
export const SyncResponseSchema = z.object({
  synced: z.object({
    patients: z.array(
      z.object({
        localId: z.number().int().optional(),
        cloudId: z.number().int(),
      })
    ),
    invoices: z.array(
      z.object({
        localId: z.number().int().optional(),
        cloudId: z.number().int(),
        originalNumber: z.string().optional(),
        newNumber: z.string().optional(),
      })
    ),
    treatments: z.array(
      z.object({
        localId: z.number().int().optional(),
        cloudId: z.number().int(),
      })
    ),
    inventoryItems: z.array(
      z.object({
        localId: z.number().int().optional(),
        cloudId: z.number().int(),
      })
    ),
    inventoryTransactions: z.array(
      z.object({
        localId: z.number().int().optional(),
        cloudId: z.number().int(),
      })
    ),
  }),
  updates: z.object({
    patients: z.array(PatientSchema),
    invoices: z.array(InvoiceSchema),
    treatments: z.array(TreatmentSchema),
    inventoryItems: z.array(z.any()),
    inventoryTransactions: z.array(z.any()),
    // Treatment sessions downloaded from cloud. Previously untyped; in
    // v2.6.0 the schema entry was added so `noShow`/`isHoliday` could
    // round-trip cleanly. Date fields come back as ISO strings (the
    // Prisma adapter serializes them server-side).
    treatmentSessions: z.array(
      z.object({
        id: z.number().int(),
        treatmentId: z.number().int(),
        sessionNumber: z.number().int(),
        date: z.string().nullable(),
        attended: z.number().int().min(0).max(1),
        painBefore: z.number().int().min(0).max(10).nullable(),
        painAfter: z.number().int().min(0).max(10).nullable(),
        notes: z.string(),
        exercisesPerformed: z.string(),
        progress: z.string().nullable(),
        cancelled: z.number().int().min(0).max(1),
        noShow: z.number().int().min(0).max(1),
        isHoliday: z.number().int().min(0).max(1),
        rescheduledDate: z.string().nullable(),
        createdAt: z.string(),
        updatedAt: z.string(),
      })
    ),
  }),
  conflicts: z.array(
    z.object({
      localId: z.number().int().optional(),
      originalNumber: z.string(),
      newNumber: z.string(),
      reason: z.string(),
    })
  ).optional(),
});

export type SyncResponse = z.infer<typeof SyncResponseSchema>;

// ============================================
// IPC RESPONSE SCHEMAS
// ============================================

/**
 * Generic IPC Response Schema
 */
export const IPCResponseSchema = z.object({
  success: z.boolean(),
  error: z.string().optional(),
});

export type IPCResponse = z.infer<typeof IPCResponseSchema>;

/**
 * Save Invoice Response Schema
 */
export const SaveInvoiceResponseSchema = IPCResponseSchema.extend({
  invoiceId: z.number().int().optional(),
});

export type SaveInvoiceResponse = z.infer<typeof SaveInvoiceResponseSchema>;

/**
 * Load Invoices Response Schema
 */
export const LoadInvoicesResponseSchema = IPCResponseSchema.extend({
  invoices: z.array(InvoiceWithPatientSchema).optional(),
});

export type LoadInvoicesResponse = z.infer<typeof LoadInvoicesResponseSchema>;

/**
 * Get Next Invoice Number Response Schema
 */
export const GetNextInvoiceNumberResponseSchema = IPCResponseSchema.extend({
  invoiceNumber: z.string().regex(/^\d{4}$/).optional(),
  source: z.enum(['backend', 'local', 'fallback']).optional(),
});

export type GetNextInvoiceNumberResponse = z.infer<typeof GetNextInvoiceNumberResponseSchema>;

// ============================================
// LAYOUT SCHEMAS
// ============================================

/**
 * Invoice Layout Schema - For customization
 */
export const InvoiceLayoutSchema = z.object({
  clinicName: z.string().max(200).default('Shree Ram Physiotherapy and Rehabilitation Center'),
  clinicAddress: z.string().max(500).default(''),
  clinicPhone: z.string().max(50).default(''),
  clinicEmail: z.string().email().optional(),
  logoUrl: z.string().url().optional(),
  theme: z.object({
    primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#5F3794'),
    secondaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#8B5CF6'),
    fontSize: z.number().min(8).max(24).default(12),
  }).optional(),
  showLogo: z.boolean().default(true),
  showHeader: z.boolean().default(true),
  showFooter: z.boolean().default(true),
});

export type InvoiceLayout = z.infer<typeof InvoiceLayoutSchema>;

// ============================================
// INVENTORY SCHEMAS
// ============================================

export const AddInventoryItemSchema = z.object({
  name: z.string().min(1, 'Name is required').max(200),
  description: z.string().max(500).nullish(),
  costPrice: z.number().min(0, 'Cost price cannot be negative'),
  sellingPrice: z.number().min(0, 'Selling price cannot be negative'),
});

export type AddInventoryItemInput = z.infer<typeof AddInventoryItemSchema>;

export const UpdateInventoryItemSchema = z.object({
  name: z.string().min(1, 'Name is required').max(200),
  description: z.string().max(500).nullish(),
  costPrice: z.number().min(0, 'Cost price cannot be negative'),
  sellingPrice: z.number().min(0, 'Selling price cannot be negative'),
});

export type UpdateInventoryItemInput = z.infer<typeof UpdateInventoryItemSchema>;

export const RecordPurchaseSchema = z.object({
  itemId: z.number().int().positive(),
  quantity: z.number().int().min(1, 'Quantity must be at least 1'),
  pricePerUnit: z.number().min(0, 'Price cannot be negative'),
  notes: z.string().max(500).nullish(),
});

export type RecordPurchaseInput = z.infer<typeof RecordPurchaseSchema>;

export const DeleteInventoryItemSchema = z.object({
  id: z.number().int().positive(),
});

export type DeleteInventoryItemInput = z.infer<typeof DeleteInventoryItemSchema>;

export const UndoInventoryTransactionSchema = z.object({
  id: z.number().int().positive(),
});

export type UndoInventoryTransactionInput = z.infer<typeof UndoInventoryTransactionSchema>;

export const AdjustStockSchema = z.object({
  itemId: z.number().int().positive(),
  adjustment: z.number().int().refine(v => v !== 0, 'Adjustment must not be zero'),
  reason: z.string().max(500).nullish(),
});

export type AdjustStockInput = z.infer<typeof AdjustStockSchema>;

export const RecordSaleSchema = z.object({
  itemId: z.number().int().positive(),
  quantity: z.number().int().min(1, 'Quantity must be at least 1'),
  pricePerUnit: z.number().min(0, 'Price cannot be negative'),
  notes: z.string().max(500).nullish(),
});

export type RecordSaleInput = z.infer<typeof RecordSaleSchema>;

export const AddExpenseSchema = z.object({
  category: z.string().min(1, 'Category is required').max(100),
  amount: z.number().min(0.01, 'Amount must be at least 0.01'),
  date: z.string().optional(),
  notes: z.string().max(500).nullish(),
});

// ============================================
// TREATMENT SESSION SCHEMAS
// ============================================

export const TreatmentSessionUpdateSchema = z.object({
  attended: z.number().int().min(0).max(1).optional(),
  painBefore: z.number().int().min(0).max(10).nullable().optional(),
  painAfter: z.number().int().min(0).max(10).nullable().optional(),
  notes: z.string().max(1000).optional(),
  exercisesPerformed: z.string().max(1000).optional(),
  progress: z.enum(['improving', 'stable', 'worsening', '']).nullable().optional(),
  cancelled: z.number().int().min(0).max(1).optional(),
  noShow: z.number().int().min(0).max(1).optional(),
  isHoliday: z.number().int().min(0).max(1).optional(),
  rescheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

export type TreatmentSessionUpdate = z.infer<typeof TreatmentSessionUpdateSchema>;

export const HolidayLeaveSchema = z.object({
  treatmentId: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format'),
  type: z.enum(['holiday', 'patient_leave', 'doctor_leave']),
  notes: z.string().max(500).optional(),
});

export type HolidayLeaveInput = z.infer<typeof HolidayLeaveSchema>;

// ============================================
// UTILITY FUNCTIONS
// ============================================

/**
 * Safe parse with detailed error messages
 */
export function validateData<T>(
  schema: z.ZodSchema<T>, 
  data: unknown
): { success: true; data: T } | { success: false; errors: string[] } {
  const result = schema.safeParse(data);
  
  if (result.success) {
    return { success: true, data: result.data };
  }
  
  const errors = result.error.issues.map((err: z.ZodIssue) => 
    `${err.path.join('.')}: ${err.message}`
  );
  
  return { success: false, errors };
}

/**
 * Validate and throw on error
 */
export function validateOrThrow<T>(schema: z.ZodSchema<T>, data: unknown): T {
  const result = validateData(schema, data);
  
  if (!result.success) {
    throw new Error(`Validation failed:\n${result.errors.join('\n')}`);
  }
  
  return result.data;
}

/**
 * Validate form data and return user-friendly errors
 */
export function validateForm<T>(
  schema: z.ZodSchema<T>, 
  data: unknown
): { valid: true; data: T } | { valid: false; fieldErrors: Record<string, string> } {
  const result = schema.safeParse(data);
  
  if (result.success) {
    return { valid: true, data: result.data };
  }
  
  const fieldErrors: Record<string, string> = {};
  result.error.issues.forEach((err: z.ZodIssue) => {
    const field = err.path.join('.');
    fieldErrors[field] = err.message;
  });
  
  return { valid: false, fieldErrors };
}
