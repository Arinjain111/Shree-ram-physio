# Backend, Supabase & Sync Architecture Audit

**Date:** 2026-12-13  
**Scope:** Production backend (`shree-ram-physio-backend.azurewebsites.net`), Supabase PostgreSQL connection, Prisma Accelerate usage, and Electron sync engine (`Frontend/electron/sync/prismaSyncEngine.ts`).

---

## 1. Current Outage Root Causes (Verified)

### A. Prisma Accelerate Is Retired & Blocking All Queries (`P6003`)
- `Backend/.env` and the production `DATABASE_URL` secret use `prisma://accelerate.prisma-data.net/?api_key=...`.
- Testing `prisma.patient.count()` against that URL fails immediately with:
  ```text
  P6003: There is a hold on your account. Reason: accelerateRetired,planLimitReached.
  ```
- Standalone Prisma Accelerate for third-party databases was officially retired on **December 1, 2026**.
- Because every backend query is routed through `prisma://...`, **zero queries are reaching Supabase**.

### B. Production Azure App Service Is Stopped (`403 Site Disabled` / `503`)
- Probing `https://shree-ram-physio-backend.azurewebsites.net`:
  - `/health` initially returned `200 OK`, while `/api/sync/status` returned `503 Service Unavailable`.
  - Immediately afterward, `/health` and `/api/patients` returned **`403 Site Disabled`** (`"Error 403 - This web app is stopped."`).
- **Why:** Azure App Service **Free (F1)** enforces **60 CPU minutes/day** and **3 CPU minutes per 5-minute rolling window**. Exceeding either quota stops the web app until the quota resets (midnight UTC for the daily limit).

### C. What `supabase_logs.json` Actually Shows
- The logs (`2026-12-13T03:37:33Z` – `03:40:05Z`) record a Supabase Postgres `17.11` restart and point-in-time recovery (`03:39:12Z` – `03:39:30Z`), returning to `database system is ready to accept connections`.
- Repeated `warning` (`01000`): `database "postgres" has a collation version mismatch` is a benign OS/glibc upgrade warning (clearable with `ALTER DATABASE postgres REFRESH COLLATION VERSION;`), **not** a connection blocker.
- There are **no** Prisma or backend query errors in Supabase logs because Prisma Accelerate rejected the queries before they reached Supabase.

---

## 2. Hosting & Database Tier Fit

| Component | Current Setup & Limits | Fits Our Workload? | Recommended Direction |
| :--- | :--- | :--- | :--- |
| **DB Proxy** | **Prisma Accelerate** (standalone retired Dec 1, 2026; old free tier 60k ops/mo) | **No** (retired + `P6003` hold) | **Remove completely.** Use `Backend/src/lib/prisma.ts`'s existing `@prisma/adapter-pg` (`PrismaPg`) with **Supabase Supavisor** (`pooler.supabase.com:6543?pgbouncer=true` for `DATABASE_URL` and `:5432` for `DIRECT_URL`). |
| **Compute** | **Azure App Service Free (F1)** (60 CPU min/day, 3 CPU min/5-min window, 1 GB RAM, no Always On, cold starts) | **Yes, after optimization** (1–2 syncs/day fits easily once N+1 loops & fallback full-syncs are removed) | **Stay on Azure F1 for now.** Increase Electron cold-start timeouts (15s → 35–45s) and align auto-sync with launch/close. *(Optional fallback: AWS EC2 `t2.micro`/`t3.micro` if F1 still throttles.)* |
| **Sync Schedule** | Intended: launch + close only.<br>Actual: also runs `startAutoSync` every **10–30 min** (`Frontend/electron/ipc/sync.ts`, `prismaSyncEngine.ts`). | **Needs tightening** | Align auto-sync / polling intervals with actual usage and fix failure fallbacks so offline/503 responses don't trigger full syncs. |

---

## 3. Problem Points & Step-by-Step Fix Plan

We will resolve these one at a time:

### ✅ Step 1 — Remove Prisma Accelerate & Switch to Direct Supabase Pooler *(Done)*
- **Files:** `Backend/package.json`, `Backend/src/lib/prisma.ts`, `Backend/.env`, `Backend/.env.example`, `.github/workflows/backend-deploy.yml`
- **Changes:**
  - Uninstall `@prisma/extension-accelerate` and remove `withAccelerate` / `prisma://` branching from `Backend/src/lib/prisma.ts`.
  - Configure `pg.Pool` cleanly (e.g., sensible `max` pool size for Supavisor transaction mode on port `6543` and SSL as required by Supabase).
  - Set `DATABASE_URL` (Supavisor `:6543` with `?pgbouncer=true`) and `DIRECT_URL` (direct `:5432` for `prisma migrate deploy`) in `.env` and deployment secrets.

### ✅ Step 2 — Eliminate N+1 Query Loops in `syncController.ts` *(Done)*
- **File:** `Backend/src/controllers/syncController.ts`
- **Problems:**
  - `syncData` loops over every `patient`, `invoice`, `treatment`, and `treatmentSession`, firing **3–4 sequential Prisma queries per record** (dedup lookups + parent existence checks + `update`/`create`). Syncing 100 records fires 300–400+ DB queries.
  - `updates.invoices` includes `patient: true` and `treatments: true` even though `updates.patients` and `updates.treatments` are already queried separately in the same response.
  - `getSyncStatus` runs 4 separate `findFirst` queries on every poll.
- **Resolution:**
  - Prefetch existing records in bulk (`findMany` with `where: { id: { in: [...] } }` / `uhid: { in: [...] }` / `(patientId, invoiceNumber)`), batch writes inside `prisma.$transaction`, and drop redundant parent existence queries when `patientIdMap` / `invoiceIdMap` / `treatmentIdMap` already resolved them.
  - Remove redundant `include: { patient: true, treatments: true }` from `updates.invoices` (or verify Electron client compatibility before trimming).
  - Replace the 4 `findFirst` queries in `getSyncStatus` with a single lightweight SQL `GREATEST(MAX(updated_at)...)` query.

### ✅ Step 3 — Fix N+1 Loop in `clinicalController.ts` *(Done)*
- **File:** `Backend/src/controllers/clinicalController.ts`
- **Problem:** `syncPresets` loops over `presets` doing sequential `findFirst` + `update`/`create` queries even though `ClinicalPreset` has `@@unique([name, category])`.
- **Resolution:** Batch with `prisma.$transaction` using `prisma.clinicalPreset.upsert` on `name_category` (or a single bulk SQL upsert).

### ✅ Step 4 — Fix Electron Sync Fallback, Polling & Azure Cold-Start Timeouts (`prismaSyncEngine.ts`, `sync.ts`) *(Done)*
- **Files:** `Frontend/electron/sync/prismaSyncEngine.ts`, `Frontend/electron/ipc/sync.ts`
- **Problems:**
  - In `shouldSync()` (lines 121–126), if `GET /api/sync/status` fails (e.g., `503`, `403`, or timeout), it returns `{ shouldSync: true }`, which immediately triggers a heavy `POST /api/sync` full-sync request.
  - `HEALTH_TIMEOUT_MS` and `STATUS_TIMEOUT_MS` are both `15_000` ms (`15s`), which can time out during an Azure F1 Docker cold start (15–45s).
  - `startAutoSync` runs every 30 minutes (`Frontend/electron/ipc/sync.ts` line 266), waking Azure F1 repeatedly throughout the day even when the intended workflow is syncing on launch, close, and manual trigger.
- **Resolution:**
  - If `/api/sync/status` fails and there are **no** local `PENDING` changes, abort/skip with backoff instead of triggering `POST /api/sync`.
  - Increase `HEALTH_TIMEOUT_MS` / `STATUS_TIMEOUT_MS` (e.g., `35_000`–`45_000` ms) so Azure F1 cold starts don't cause false offline errors.
  - Align `startAutoSync` with the launch/close/manual sync workflow (or increase the interval significantly) to avoid unnecessary Azure F1 wakeups.

### ✅ Step 5 — Secure `/api/sync` Route with `requireApiKey` *(Done)*
- **File:** `Backend/src/server.ts`
- **Problem:** Line 83 mounts `app.use('/api/sync', syncRoutes)` **without** `requireApiKey`, unlike all other `/api/*` routes. Anyone on the internet can hit `/api/sync` and `/api/sync/status` and trigger DB queries.
- **Resolution:** Add `requireApiKey` to `/api/sync` (and verify `Frontend/electron/services/http.ts` already sends `x-api-key` on all requests).

### ⏳ Step 6 — Re-enable & Verify Azure App Service F1 (Optional Fallback: AWS EC2)
- **Files:** `.github/workflows/backend-deploy.yml`
- **Resolution:**
  - Start/re-enable `shree-ram-physio-backend` in Azure Portal and update GitHub Secrets (`DATABASE_URL` → Supabase Session Pooler `:5432`, `DIRECT_URL` → Supabase `:5432`).
  - Deploy via `.github/workflows/backend-deploy.yml` and monitor Azure App Service **Quotas** (CPU minutes/day and 5-min short quota) for a few days.
  - *(Optional fallback)* Only migrate to AWS EC2 Free Tier (`t2.micro` / `t3.micro` with Docker + Caddy/Nginx) if Azure F1 cold starts or CPU quotas still cause interruptions.

---

## 4. Deep Backend Audit Findings (Best Practices & Remaining Fixes)

### ✅ Step 7 — Reliability, Pool Safety & Rate Limiter Fixes *(Done)*
- **Files:** `Backend/src/lib/prisma.ts`, `Backend/src/server.ts`
- **Problems:**
  - `new Pool(...)` in `prisma.ts` has no `pool.on('error', ...)` listener; idle Postgres/Supabase disconnects emit unhandled `'error'` events and crash the Node process.
  - `SIGINT`/`SIGTERM` in `server.ts` calls `prisma.$disconnect()` without closing the HTTP `server` (`server.close(...)`) or calling `pool.end()`.
  - `app.use('/api/', standardLimiter)` runs after `app.use('/api/sync', syncLimiter)` and `app.use('/api/database', resetLimiter)`, double-counting `/api/sync` and `/api/database` requests and capping `/api/sync` at `100` instead of `300`.
  - `/health` always returns `200` even when Postgres is unreachable; adding `/health/ready` (`SELECT 1`) allows checking DB readiness without waking DB on every Docker liveness ping.

### ✅ Step 8 — Security, Privacy & Error Handling Hardening *(Done)*
- **Files:** `Backend/src/middleware/auth.ts`, `Backend/src/middleware/errorHandler.ts`, `Backend/src/middleware/requestLogger.ts`, `.github/workflows/backend-deploy.yml`
- **Problems:**
  - `requireApiKey` fails open (`if (!API_KEY) return next();`) even in production and uses `!==` instead of `crypto.timingSafeEqual`; `backend-deploy.yml` defaults an empty secret to `'not-set'` *(already removed in workflow)*.
  - `errorHandler.ts` leaks raw `err.message` on `500` errors in production and does not map Prisma errors (`P2002` → `409`, `P2025` → `404`, `P2003` → `400`).
  - `requestLogger.ts` logs full `req.body` at `debug` level (including patient PII) instead of summarizing body keys/sizes.
  - *(Fixed in Step 7)* `server.ts` previously logged `dbUrl.substring(0, 50)` at startup, which exposed part of the DB password in Azure logs — rotate the Supabase DB password once all fixes are deployed.

### ✅ Step 9 — Controller Bug Fixes, N+1 Cleanup & Pagination Safety *(Done)*
- **Files:** `Backend/src/controllers/invoice.ts`, `Backend/src/controllers/patient.ts`, `Backend/src/controllers/treatmentPreset.ts`, `Backend/src/routes/session.ts`
- **Problems:**
  - `createInvoice` validates `discount`, `discountType`, and `treatments[].duration` in Zod, then drops them when writing to Prisma.
  - `updateInvoice` destructures `paymentStatus` and `amountPaid` and never updates them (nor `notes`, `paymentMethod`, `TransactionId`, `discount`, `discountType`, `t.duration`), and `if (total && ...)` skips `total: 0`.
  - `updatePatient` uses `if (age)` which skips `age: 0`; `searchPatients` lacks `mode: 'insensitive'` for PostgreSQL.
  - `treatmentPreset.ts` `syncPresets` still loops with `findFirst` + `update`/`create` (N+1); `getAllPresets`, `getAllPatients`, and `getAllInvoices` run `findMany` + `count` sequentially without validating/clamping `page`/`pageSize`.
  - `deleteInvoice`, `deletePreset`, and `DELETE /api/sessions/:id` do a redundant `findUnique` before `delete` instead of catching `P2025`.

### ✅ Step 10 — Schema `updatedAt` Indexes & Dead Code Cleanup *(Done)*
- **Files:** `Backend/prisma/schema.prisma`, `Backend/package.json`, `Backend/src/controllers/resetController.ts`, `Backend/src/types/sync.types.ts`, `Backend/web.config`, `Backend/.deployment`
- **Problems:**
  - `Patient`, `Invoice`, `Treatment`, and `TreatmentSession` lack `@@index([updatedAt])`, causing sequential scans on every `syncData` and `getSyncStatus` query.
  - `resetController.ts` and `sync.types.ts` are unused/stale; `web.config` and `.deployment` are legacy Windows IIS artifacts; `package.json` `prisma:migrate` / `prisma:deploy` scripts still alias `prisma db push` instead of `prisma migrate deploy`.

---

## 5. Sync Correctness & Observability Follow-ups

### ✅ Step 11 — Return `serverTimestamp` Cursor & Partial Sync Failure Details *(Done)*
- **Files:** `Backend/src/controllers/syncController.ts`
- **Problems:**
  - `syncData` logs per-record failures inside `executeBatchedWithIsolation` (`onError`) but still returns `{ success: true }` with no `failed` / `errors` breakdown in the response payload.
  - `syncData` does not return a `serverTimestamp` captured **before** fetching `updates`, forcing the client to use its own local `syncLog.createdAt` (which can miss server writes made between the DB query and local commit, or due to clock skew).
- **Resolution:**
  - Capture `const serverTimestamp = new Date().toISOString()` immediately before the `updates` `Promise.all(...)` queries and include `serverTimestamp` in the JSON response.
  - Collect per-entity failure summaries (`failed: { patients, invoices, treatments, treatmentSessions }`, `errors`) in `SyncResult` and include them in the response so the Electron client never treats partial failures as clean success.
