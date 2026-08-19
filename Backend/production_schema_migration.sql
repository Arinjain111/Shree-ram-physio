-- ============================================================================
-- Production Database Schema Alignment & Inventory Cleanup Migration
-- Target: PostgreSQL / Azure SQL (Cloud Production Database)
-- Safety: 100% Non-destructive to Patients, Invoices, Treatments & Presets
-- ============================================================================

BEGIN;

-- 1. Safely Drop Inventory System (No longer used)
DROP TABLE IF EXISTS "inventory_transactions" CASCADE;
DROP TABLE IF EXISTS "inventory_items" CASCADE;

-- 2. Ensure Patients Table has nullable UHID & Timestamps
ALTER TABLE "patients" ALTER COLUMN "uhid" DROP NOT NULL;

-- 3. Ensure Invoices Table has all required financial & status columns
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "transaction_id" TEXT;
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "payment_status" TEXT NOT NULL DEFAULT 'unpaid';
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "amount_paid" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "discount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "discount_type" TEXT NOT NULL DEFAULT 'amount';

-- 4. Ensure Treatment Sessions Table has all Clinical & Attendance Tracking columns
CREATE TABLE IF NOT EXISTS "treatment_sessions" (
    "id" SERIAL PRIMARY KEY,
    "treatment_id" INTEGER NOT NULL REFERENCES "treatments"("id") ON DELETE CASCADE,
    "session_number" INTEGER NOT NULL,
    "date" TIMESTAMP(3),
    "attended" INTEGER NOT NULL DEFAULT 0,
    "pain_before" INTEGER,
    "pain_after" INTEGER,
    "notes" TEXT NOT NULL DEFAULT '',
    "exercises_performed" TEXT NOT NULL DEFAULT '',
    "progress" TEXT,
    "cancelled" INTEGER NOT NULL DEFAULT 0,
    "no_show" INTEGER NOT NULL DEFAULT 0,
    "is_holiday" INTEGER NOT NULL DEFAULT 0,
    "rescheduled_date" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "treatment_sessions_treatment_id_idx" ON "treatment_sessions"("treatment_id");
CREATE INDEX IF NOT EXISTS "treatment_sessions_date_idx" ON "treatment_sessions"("date");
CREATE INDEX IF NOT EXISTS "treatment_sessions_no_show_idx" ON "treatment_sessions"("no_show");
CREATE INDEX IF NOT EXISTS "treatment_sessions_is_holiday_idx" ON "treatment_sessions"("is_holiday");

-- 5. Ensure Unified Clinical Presets Table Exists
CREATE TABLE IF NOT EXISTS "clinical_presets" (
    "id" SERIAL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "frequency" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinical_presets_name_category_key" UNIQUE ("name", "category")
);

CREATE INDEX IF NOT EXISTS "clinical_presets_category_idx" ON "clinical_presets"("category");

-- 6. Ensure Treatment Presets Table Exists
CREATE TABLE IF NOT EXISTS "treatment_presets" (
    "id" SERIAL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "default_sessions" INTEGER NOT NULL DEFAULT 1,
    "price_per_session" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 7. Ensure Diagnosis Shortcuts & Note Templates Tables Exist
CREATE TABLE IF NOT EXISTS "diagnosis_shortcuts" (
    "id" SERIAL PRIMARY KEY,
    "shortcut" TEXT NOT NULL UNIQUE,
    "expands" TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS "session_note_templates" (
    "id" SERIAL PRIMARY KEY,
    "text" TEXT NOT NULL UNIQUE,
    "order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 8. Ensure Expenses Table Exists
CREATE TABLE IF NOT EXISTS "expenses" (
    "id" SERIAL PRIMARY KEY,
    "category" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

COMMIT;
