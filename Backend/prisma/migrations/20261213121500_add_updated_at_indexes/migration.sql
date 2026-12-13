-- Add updated_at indexes for incremental sync queries and MAX(updated_at) status checks
CREATE INDEX IF NOT EXISTS "patients_updated_at_idx" ON "patients"("updated_at");
CREATE INDEX IF NOT EXISTS "invoices_updated_at_idx" ON "invoices"("updated_at");
CREATE INDEX IF NOT EXISTS "treatments_updated_at_idx" ON "treatments"("updated_at");
CREATE INDEX IF NOT EXISTS "treatment_sessions_updated_at_idx" ON "treatment_sessions"("updated_at");
