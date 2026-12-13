import { app, BrowserWindow, dialog } from 'electron';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { setupAutoUpdates } from './services/autoUpdate';
import { getPrismaClient, disconnectPrisma } from './database/prisma';
import { initializeDatabase } from './database/initDatabase';
import { PrismaSyncEngine } from './sync/prismaSyncEngine';
import { registerIpcHandlers } from './ipc/index';
import { logger } from './utils/logger';
import { getBackendUrl } from './config/backend';

// Vite plugin provides these globals - declare them for TS
declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string;
declare const MAIN_WINDOW_VITE_NAME: string;

// Early diagnostics
logger.info('main', 'starting process', { pid: process.pid, argv: process.argv, cwd: process.cwd() });

// Enable GPU rasterization and zero-copy rendering for fast boot & smooth UI
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');

// Global error handlers to avoid silent exits in dev
process.on('uncaughtException', (err) => {
  logger.error('main', 'uncaughtException', { error: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined });
});

process.on('unhandledRejection', (reason) => {
  logger.error('main', 'unhandledRejection', { reason: reason instanceof Error ? reason.message : String(reason) });
});

dotenv.config();

// Global references
let mainWindow: BrowserWindow | null = null;
let syncEngine: PrismaSyncEngine | null = null;
let isExiting = false;
let isShuttingDown = false;
let launchSyncTimer: NodeJS.Timeout | null = null;

async function handleShutdownWithSync(): Promise<void> {
  if (isShuttingDown || isExiting) return;
  isShuttingDown = true;

  if (launchSyncTimer) {
    clearTimeout(launchSyncTimer);
    launchSyncTimer = null;
  }

  if (syncEngine) {
    try {
      // Wait for any active download/preset sync to finish and prevent queued restarts
      await syncEngine.waitForActiveSync(true);

      const summary = await syncEngine.getPendingSummary();
      if (summary.total > 0 && mainWindow && !mainWindow.isDestroyed()) {
        const isConnected = await syncEngine.checkConnectivity();
        mainWindow.webContents.send('show-exit-sync-dialog', {
          isConnected,
          summary,
        });

        if (isConnected) {
          let syncSucceeded = false;
          let syncErrorMessage: string | undefined;
          try {
            const result = await syncEngine.performSync(true, { allowDuringShutdown: true });
            syncSucceeded = result.success;
            if (!result.success) {
              syncErrorMessage = result.message;
            }
            logger.info('app', 'Shutdown sync finished', { success: result.success, result: result.message });
          } catch (err) {
            syncErrorMessage = err instanceof Error ? err.message : String(err);
            logger.warn('app', 'Shutdown sync encountered error', {
              error: syncErrorMessage,
            });
          }

          if (syncSucceeded) {
            isExiting = true;
            syncEngine.stopAutoSync();
            await disconnectPrisma();
            app.exit(0);
          } else {
            // Keep ShutdownSyncModal open and allow user's Retry Connection click
            syncEngine.setShuttingDown(false);
            const updatedSummary = await syncEngine.getPendingSummary();
            mainWindow.webContents.send('show-exit-sync-dialog', {
              isConnected: false,
              summary: updatedSummary,
              errorMessage: syncErrorMessage || 'Cloud sync failed. Please retry or close anyway.',
            });
            isShuttingDown = false;
          }
        } else {
          // Wait for user decision in ShutdownSyncModal (Retry or Close Anyway)
          syncEngine.setShuttingDown(false);
          isShuttingDown = false;
        }
        return;
      }
    } catch (err) {
      logger.warn('app', 'Error checking pending count during shutdown', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  isExiting = true;
  if (syncEngine) {
    syncEngine.stopAutoSync();
    syncEngine = null;
  }
  await disconnectPrisma();
  app.exit(0);
}

// Ensure single instance
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
const shouldOpenDevTools = isDev && process.env.ELECTRON_OPEN_DEVTOOLS !== '0';

function createWindow() {
  logger.info('main', 'Creating main window', { isDev });
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    backgroundColor: '#f8fafc',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  // Suppress unnecessary DevTools warnings
  mainWindow.webContents.on('console-message', (event, ...args: any[]) => {
    // Handle both old and new Electron versions
    const message = typeof args[0] === 'object' ? args[0].message : args[1];

    if (typeof message === 'string' && (message.includes('Autofill') || message.includes("wasn't found"))) {
      event.preventDefault();
    }
  });

  // In Forge, these globals are injected. In Electron Builder they may be undefined.
  const devServerUrl = (typeof MAIN_WINDOW_VITE_DEV_SERVER_URL !== 'undefined')
    ? MAIN_WINDOW_VITE_DEV_SERVER_URL
    : process.env.VITE_DEV_SERVER_URL;

  let viteName = (typeof MAIN_WINDOW_VITE_NAME !== 'undefined')
    ? MAIN_WINDOW_VITE_NAME
    : 'main_window';

  // Fix for undefined viteName in packaged app
  if (!viteName || viteName === 'undefined') {
    logger.warn('main', 'viteName was undefined, enforcing "main_window"');
    viteName = 'main_window';
  }

  if (devServerUrl) {
    // Development mode - load from Vite dev server
    logger.info('main', 'Loading dev URL', { url: devServerUrl });
    mainWindow.loadURL(devServerUrl);
    if (shouldOpenDevTools) {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    // Production mode - load from built files
    // Electron Builder/Vite build outputs to `dist/index.html`
    const candidates = [
      path.join(__dirname, `../renderer/${viteName}/index.html`), // legacy Forge layout
      path.join(__dirname, '../dist/index.html'),                 // current Vite layout
    ];

    const fs = require('fs');
    const indexPath = candidates.find((p: string) => {
      try {
        return fs.existsSync(p);
      } catch {
        return false;
      }
    });

    logger.debug('main', 'Production index candidates', { candidates });
    logger.info('main', 'Loading production index.html', { path: indexPath });

    if (!indexPath) {
      throw new Error(`Cannot find renderer index.html. Tried:\n${candidates.join('\n')}`);
    }

    mainWindow.loadFile(indexPath);
    // Do not auto-open DevTools in packaged builds
    if (shouldOpenDevTools) {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  }

  let windowShown = false;
  const showWindow = () => {
    if (!windowShown && mainWindow) {
      windowShown = true;
      logger.debug('main', 'showing main window');
      mainWindow.show();
    }
  };

  mainWindow.once('ready-to-show', showWindow);

  // Fast fallback to guarantee window visibility
  setTimeout(showWindow, 600);

  mainWindow.webContents.on('did-finish-load', () => {
    logger.debug('main', 'did-finish-load');
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    logger.error('main', 'did-fail-load', { errorCode, errorDescription, validatedURL });
  });

  mainWindow.on('close', (e) => {
    if (isExiting) {
      return;
    }
    e.preventDefault();
    void handleShutdownWithSync();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  // 1. Create window immediately so renderer HTML/CSS/JS starts parsing in parallel with DB boot
  createWindow();

  // 2. Initialize SQLite tables & Prisma in parallel
  try {
    await initializeDatabase();
    const prisma = getPrismaClient();
    await prisma.$executeRawUnsafe('PRAGMA foreign_keys = ON');
    await prisma.$executeRawUnsafe('PRAGMA journal_mode = WAL');
    await prisma.$executeRawUnsafe('PRAGMA synchronous = NORMAL');
    logger.info('main', 'Prisma client initialized with WAL mode');
  } catch (error: any) {
    logger.error('main', 'Database initialization failed', { error: error?.message, stack: error?.stack });
    dialog.showErrorBox('Database Error', `Failed to initialize database: ${error.message}\n${error.stack || ''}`);
  }

  // 3. Initialize sync engine and register IPC handlers
  const backendUrl = getBackendUrl();
  syncEngine = new PrismaSyncEngine(backendUrl);
  registerIpcHandlers(syncEngine);

  // 4. Deferred background tasks (updates & launch sync; shutdown sync runs on close)
  setupAutoUpdates();
  launchSyncTimer = setTimeout(() => {
    launchSyncTimer = null;
    syncEngine?.performSync().catch((err) => {
      logger.warn('sync', 'Initial sync notice', { error: err instanceof Error ? err.message : String(err) });
    });
  }, 2500);
});

app.on('before-quit', (event) => {
  if (isExiting) {
    return;
  }
  event.preventDefault();
  void handleShutdownWithSync();
});

app.on('window-all-closed', () => {
  // On macOS, apps stay open until explicitly quit
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
