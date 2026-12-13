import { contextBridge, ipcRenderer } from 'electron';

const ALLOWED_INVOKE_CHANNELS = new Set([
  'add-custom-clinical',
  'add-expense',
  'add-holiday-leave',
  'add-treatment-preset',
  'bulk-mark-today-attended',
  'check-connectivity',
  'check-for-updates',
  'choose-save-location',
  'create-patient',
  'delete-clinical-preset',
  'delete-expense',
  'delete-invoice',
  'delete-patient',
  'delete-treatment-preset',
  'delete-treatment-session',
  'force-close-app',
  'force-sync-push',
  'get-billing-summary',
  'get-calendar-sessions',
  'get-clinical-suggestions',
  'get-database-stats',
  'get-expenses',
  'get-invoice',
  'get-invoice-settings',
  'get-next-clinical-predictions',
  'get-next-invoice-number',
  'get-overdue-sessions',
  'get-pain-trend',
  'get-patient',
  'get-patient-sessions-summary',
  'get-patients',
  'get-pending-summary',
  'get-recent-clinical',
  'get-save-location',
  'get-session-analytics',
  'get-session-stats',
  'get-sync-status',
  'get-today-sessions',
  'get-upcoming-sessions',
  'increment-clinical-frequency',
  'increment-diagnosis-frequency',
  'install-update',
  'load-clinical-presets',
  'load-invoices',
  'load-layout',
  'load-patients',
  'load-treatment-presets',
  'mark-patient-date-attended',
  'mark-patient-date-no-show',
  'mark-session-attended',
  'mark-session-no-show',
  'preview-only',
  'print-invoice',
  'print-invoice-and-preview',
  'print-invoice-save-and-preview',
  'record-payment',
  'reset-all-databases',
  'reset-cloud-database',
  'reset-local-database',
  'reset-sync-timestamp',
  'reset-treatment-session',
  'save-invoice',
  'save-layout',
  'search-patients',
  'select-logo',
  'set-auto-save-invoice-pdf',
  'set-save-location',
  'sync-clinical-presets-from-cloud',
  'sync-now',
  'sync-presets-from-cloud',
  'update-invoice',
  'update-patient',
  'update-treatment-preset',
  'update-treatment-session',
]);

const ALLOWED_ON_CHANNELS = new Set([
  'app:log',
  'show-exit-sync-dialog',
  'sync-completed',
  'sync-failed',
  'sync-progress',
  'update-status',
]);

type Listener = (...args: unknown[]) => void;
type WrappedListener = (event: Electron.IpcRendererEvent, ...args: unknown[]) => void;
const listenerMap = new WeakMap<Listener, Map<string, WrappedListener>>();

contextBridge.exposeInMainWorld('electronAPI', {
  invoke: (channel: string, ...args: unknown[]) => {
    if (!ALLOWED_INVOKE_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`Blocked unauthorized IPC invoke channel: ${channel}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  },
  on: (channel: string, listener: Listener) => {
    if (!ALLOWED_ON_CHANNELS.has(channel)) {
      return () => {};
    }
    const subscription: WrappedListener = (_event, ...args) => listener(...args);
    let channelMap = listenerMap.get(listener);
    if (!channelMap) {
      channelMap = new Map();
      listenerMap.set(listener, channelMap);
    }
    channelMap.set(channel, subscription);
    ipcRenderer.on(channel, subscription);
    return () => {
      ipcRenderer.removeListener(channel, subscription);
      channelMap?.delete(channel);
    };
  },
  removeListener: (channel: string, listener: Listener) => {
    const subscription = listenerMap.get(listener)?.get(channel);
    if (subscription) {
      ipcRenderer.removeListener(channel, subscription);
      listenerMap.get(listener)?.delete(channel);
    }
  },
});
