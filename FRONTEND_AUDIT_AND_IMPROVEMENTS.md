# Frontend, Electron & Sync Architecture Audit

**Date:** 2026-12-13  
**Scope:** Electron main/preload/IPC (`Frontend/electron/`), local SQLite sync engine (`Frontend/electron/sync/prismaSyncEngine.ts`), and React UI/hooks (`Frontend/src/`).

---

## 1. Sync Architecture & Lifecycle Findings

### ✅ Step 1 — Fix Sync Triggers, Pending Counts & Shutdown Flow *(Done)*
- **Files:** `Frontend/electron/main.ts`, `Frontend/electron/sync/prismaSyncEngine.ts`, `Frontend/electron/ipc/sync.ts`, `Frontend/src/components/common/ShutdownSyncModal.tsx`, `Frontend/src/components/common/SyncProgressHUD.tsx`, `Frontend/src/pages/Settings.tsx`
- **Problems:**
  - `main.ts` (line 236) calls `syncEngine.startAutoSync(10 * 60 * 1000)`, waking Azure F1 every 10 minutes all day instead of matching the launch + close + manual sync workflow.
  - `getPendingSummary()` and `getSyncStatus()` in `prismaSyncEngine.ts` (lines 1423 & 1505) only sum `patients + invoices`, ignoring pending `treatments` and `treatmentSessions`. If a user only logs session attendance/pain/holidays, `summary.total === 0` and shutdown sync is skipped.
  - `getSyncStatus()` probes `/health` with a `3000ms` timeout (line 1486), which fails during Azure F1 cold starts (15–45s), and `Settings.tsx` (line 39) polls `get-sync-status` every 60s while on the Sync tab.
  - `before-quit` in `main.ts` (line 244) is `async` before calling `event.preventDefault()` — in Electron, `event.preventDefault()` must be called synchronously before any `await` or the app quits immediately. Shutdown sync logic is also duplicated between `mainWindow.on('close')` and `before-quit`, and `force-close-app` in `ipc/sync.ts` calls `app.exit(0)` without `await disconnectPrisma()`.
  - `ShutdownSyncModal.tsx` `handleRetryConnection` (line 88) invokes `sync-now` without exiting the app afterward, leaving the exit modal open after sync finishes.
  - `SyncProgressHUD.tsx` (lines 94–98) has a `10s` safety watchdog that hides the HUD mid-sync during Azure F1 cold starts or large payloads.
- **Resolution:**
  - Remove/align `startAutoSync` in `main.ts` with launch + close + manual sync (or configurable long interval) and decouple `Settings.tsx` status display from waking Azure every 60s.
  - Include `treatments + treatmentSessions` in `getPendingSummary()` / `getSyncStatus()` pending totals, and increase `/health` probe timeout in `getSyncStatus()`.
  - Unify shutdown sync in `mainWindow.on('close')` / `before-quit` with synchronous `event.preventDefault()`, disconnect Prisma on `force-close-app`, and trigger app exit after `ShutdownSyncModal` retry sync completes.
  - Increase/disable `SyncProgressHUD` watchdog while an active sync is in flight (hide on `completed` / `error` or explicit dismiss).

---

## 2. Electron Security, Preload & IPC Listener Bugs

### ✅ Step 2 — Fix Preload IPC Leaks, `useSyncManager` Bug & Harden Security *(Done)*
- **Files:** `Frontend/electron/preload.ts`, `Frontend/electron/main.ts`, `Frontend/src/hooks/useSyncManager.ts`, `Frontend/src/hooks/useAutoUpdater.ts`, `Frontend/src/main.tsx`
- **Problems:**
  - `preload.ts` wraps listeners in `(_event, ...args) => listener(...args)` and returns a cleanup function, so `ipcRenderer.removeListener(channel, originalListener)` does nothing. Both `useSyncManager.ts` (line 97) and `useAutoUpdater.ts` (line 33) leak IPC listeners on unmount/remount.
  - Because `preload.ts` strips `_event`, `handleSyncCompleted(_event, data)` in `useSyncManager.ts` (line 83) receives `data` as `_event` and `undefined` as `data` — `lastSyncTime` never updates from `sync-completed`.
  - `preload.ts` exposes raw `invoke(channel)` and `on(channel)` without an IPC channel allowlist.
  - `main.ts` sets `webSecurity: false` (line 70) and calls `process.removeAllListeners('warning')` (line 20).
  - `Frontend/src/main.tsx` (lines 12–24) writes raw `message` / `error.stack` into `errDiv.innerHTML` in `window.onerror` (XSS risk and permanent full-screen overlay for non-startup errors).
- **Resolution:**
  - Use the cleanup function returned by `ipcRenderer.on(...)` in `useSyncManager.ts` and `useAutoUpdater.ts`, fix `handleSyncCompleted(data)` signature, and add a channel allowlist in `preload.ts`.
  - Remove `webSecurity: false` and `process.removeAllListeners('warning')` in `main.ts` (verify local `file://` + Vite dev loading works cleanly with `webSecurity: true`).
  - Replace `innerHTML` with `textContent` in `main.tsx` and scope/dismiss the error overlay properly.

---

## 3. Local SQLite Performance, Reset Completeness & Cleanup

### ✅ Step 3 — Batch Preset Syncs, Complete DB Reset & Dead Code Cleanup *(Done)*
- **Files:** `Frontend/electron/ipc/clinical.ts`, `Frontend/electron/ipc/presets.ts`, `Frontend/electron/ipc/sync.ts`, `Frontend/src/config/backend.ts`
- **Problems:**
  - `sync-clinical-presets-from-cloud` (`clinical.ts` lines 139–165) and `sync-presets-from-cloud` (`presets.ts` lines 60–99) run sequential `findFirst` + `update`/`create` N+1 loops on SQLite instead of a single `$transaction` with prefetched lookups.
  - `reset-local-database` and `reset-all-databases` (`ipc/sync.ts` lines 138–150 & 245–257) only delete `treatment`, `invoice`, `patient`, and `treatmentPreset`, leaving `expense`, `clinicalPreset`, and `syncLog` behind and not calling `clearAllCache()`.
  - `Frontend/src/config/backend.ts` is unused dead code in the renderer (all backend HTTP calls go through Electron main IPC).
- **Resolution:**
  - Prefetch existing presets in 1 `findMany` and batch updates/creates inside `prisma.$transaction` in `clinical.ts` and `presets.ts`.
  - Include `expense`, `clinicalPreset`, and `syncLog` (as appropriate) + `clearAllCache()` in `reset-local-database` / `reset-all-databases`.
  - Remove unused `Frontend/src/config/backend.ts` (after verifying zero imports).

---

## 4. Sync Correctness & Lifecycle Edge Cases

### ✅ Step 4 — Fix Shutdown In-Flight Race, Cursor Skew, Partial Failures & Status Messaging *(Done)*
- **Files:** `Frontend/electron/sync/prismaSyncEngine.ts`, `Frontend/electron/main.ts`, `Frontend/prisma/schema.prisma` (optional cursor field or `SyncLog.syncedAt`)
- **Problems:**
  - **Shutdown race (`prismaSyncEngine.ts:132-137`, `main.ts:56-67`):** When `this.isSyncing` is already `true`, `performSync(true)` immediately returns `{ success: true, message: 'Sync already in progress' }`. `handleShutdownWithSync()` in `main.ts` then disconnects Prisma and calls `app.exit(0)` while the earlier sync is still running.
  - **Partial failures reported as success (`prismaSyncEngine.ts:1220-1265`):** Preset sync errors are caught and logged as warnings, and backend per-record failures aren't surfaced — `syncLog` records `status: 'success'` and the UI shows success even though records remain `PENDING`.
  - **Incremental cursor clock skew (`prismaSyncEngine.ts:234-239`):** Uses local `lastSuccessfulSync.createdAt` (recorded *after* the server response) as the next `lastSyncTime` cursor, which can miss server updates occurring between the server's `findMany` snapshot and the client's local timestamp (or across clock skew).
  - **Misleading status messages & 15s health probe (`prismaSyncEngine.ts:118-127`, `209-227`, `1484`):** When `GET /api/sync/status` fails, `shouldSync()` returns `shouldSync: false` and `performSync()` still emits `'All data is up to date'` (`sync-completed`) to the UI. `getSyncStatus()` also still uses a `15000ms` `/health` timeout instead of `45000ms` (`HEALTH_TIMEOUT_MS`).
- **Resolution:**
  - Track `activeSyncPromise` in `PrismaSyncEngine`; when `performSync(true)` is called while a sync is in flight, await `activeSyncPromise` (and run a follow-up sync if pending changes remain) before `handleShutdownWithSync()` disconnects Prisma and exits.
  - Consume `serverTimestamp` from the `/api/sync` response and store it (e.g. in `syncLog.syncedAt`) as the next `lastSyncTime` cursor.
  - Check backend `failed` / `errors` and preset-sync outcomes; if any failed, mark the run as partial/warning instead of unconditional `'All data is up to date'` / `success`.
  - Distinguish a failed `/api/sync/status` check from `'All data is up to date'` in `shouldSync()` / `performSync()`, and align `getSyncStatus()` `/health` timeout with `HEALTH_TIMEOUT_MS` (`45_000` ms).
