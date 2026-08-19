import React, { useEffect, useState, useMemo } from 'react';
import {
  ArrowPathIcon,
  CloudArrowUpIcon,
  ExclamationTriangleIcon,
  XMarkIcon,
  CheckCircleIcon,
  WifiIcon,
  InformationCircleIcon,
} from '@heroicons/react/24/outline';

interface PendingSummary {
  total: number;
  patients: number;
  invoices: number;
  treatments: number;
  treatmentSessions: number;
}

interface SyncProgress {
  stage: 'preparing' | 'uploading' | 'downloading' | 'processing' | 'completed' | 'error';
  completed: number;
  total: number;
  message: string;
  percent?: number;
}

const ShutdownSyncModal: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [isConnected, setIsConnected] = useState(true);
  const [summary, setSummary] = useState<PendingSummary | null>(null);
  const [progress, setProgress] = useState<SyncProgress>({
    stage: 'preparing',
    completed: 0,
    total: 0,
    message: 'Preparing synchronization...',
  });
  const [isRetrying, setIsRetrying] = useState(false);

  useEffect(() => {
    if (!window.electronAPI) return;

    const cleanupDialog = window.electronAPI.on('show-exit-sync-dialog', (data: any) => {
      if (data) {
        setIsConnected(Boolean(data.isConnected));
        setSummary(data.summary || null);
        setProgress({
          stage: data.isConnected ? 'uploading' : 'preparing',
          completed: 0,
          total: data.summary?.total || 0,
          message: data.isConnected ? 'Connecting to cloud database...' : 'Offline',
        });
        setIsOpen(true);
      }
    });

    const cleanupProgress = window.electronAPI.on('sync-progress', (data: any) => {
      if (data) {
        setProgress(data);
      }
    });

    return () => {
      if (cleanupDialog) cleanupDialog();
      if (cleanupProgress) cleanupProgress();
    };
  }, []);

  const handleCloseAnyway = async () => {
    if (window.electronAPI) {
      await window.electronAPI.invoke('force-close-app');
    }
  };

  const handleRetryConnection = async () => {
    if (!window.electronAPI) return;
    setIsRetrying(true);
    try {
      const res = await window.electronAPI.invoke('check-connectivity') as { connected: boolean };
      if (res?.connected) {
        setIsConnected(true);
        setProgress(prev => ({
          ...prev,
          stage: 'uploading',
          message: 'Connection restored! Starting synchronization...',
        }));
        // Trigger manual sync
        await window.electronAPI.invoke('sync-now');
      } else {
        setIsConnected(false);
      }
    } catch {
      setIsConnected(false);
    } finally {
      setIsRetrying(false);
    }
  };

  const percent = useMemo(() => {
    if (progress.percent !== undefined) return progress.percent;
    if (!progress.total || progress.total === 0) return isConnected ? 15 : 0;
    const p = Math.round((progress.completed / progress.total) * 100);
    return Math.min(100, Math.max(5, p));
  }, [progress, isConnected]);

  const estimatedSeconds = useMemo(() => {
    const remaining = Math.max(0, (progress.total || summary?.total || 0) - progress.completed);
    if (remaining === 0) return 0;
    // Estimate ~15ms per record + 1s network overhead
    return Math.max(1, Math.ceil((remaining * 15) / 1000 + 1));
  }, [progress, summary]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/80 backdrop-blur-md animate-fade-in">
      <div className="relative w-full max-w-lg overflow-hidden bg-white border shadow-2xl rounded-2xl border-slate-100 dark:bg-slate-900 dark:border-slate-800">
        {/* Accent Header Banner */}
        <div className={`h-2 w-full ${isConnected ? 'bg-linear-to-r from-indigo-500 via-purple-500 to-pink-500' : 'bg-linear-to-r from-amber-400 to-orange-500'}`} />

        <div className="p-6 md:p-8">
          {isConnected ? (
            /* ONLINE SYNCING STATE */
            <div className="space-y-6">
              <div className="flex items-start gap-4">
                <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 shrink-0">
                  {progress.stage === 'completed' ? (
                    <CheckCircleIcon className="w-8 h-8 text-emerald-500 animate-bounce" />
                  ) : (
                    <CloudArrowUpIcon className="w-8 h-8 animate-pulse" />
                  )}
                </div>

                <div className="flex-1">
                  <h3 className="text-xl font-bold text-slate-900 dark:text-white">
                    {progress.stage === 'completed' ? 'Sync Complete!' : 'Syncing Data Before Exit...'}
                  </h3>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    {progress.stage === 'completed'
                      ? 'All changes backed up. Closing application...'
                      : 'Saving your latest clinic records and invoices to the cloud.'}
                  </p>
                </div>
              </div>

              {/* Pending Records Breakdown Badges */}
              {summary && summary.total > 0 && (
                <div className="grid grid-cols-4 gap-2 p-3 border rounded-xl bg-slate-50 dark:bg-slate-800/60 border-slate-200/80 dark:border-slate-700/60 text-center">
                  <div className="p-1">
                    <span className="block text-xs font-medium text-slate-500 dark:text-slate-400">Invoices</span>
                    <span className="text-sm font-bold text-slate-900 dark:text-white">{summary.invoices}</span>
                  </div>
                  <div className="p-1 border-l border-slate-200 dark:border-slate-700">
                    <span className="block text-xs font-medium text-slate-500 dark:text-slate-400">Patients</span>
                    <span className="text-sm font-bold text-slate-900 dark:text-white">{summary.patients}</span>
                  </div>
                  <div className="p-1 border-l border-slate-200 dark:border-slate-700">
                    <span className="block text-xs font-medium text-slate-500 dark:text-slate-400">Treatments</span>
                    <span className="text-sm font-bold text-slate-900 dark:text-white">{summary.treatments}</span>
                  </div>
                  <div className="p-1 border-l border-slate-200 dark:border-slate-700">
                    <span className="block text-xs font-medium text-slate-500 dark:text-slate-400">Sessions</span>
                    <span className="text-sm font-bold text-slate-900 dark:text-white">{summary.treatmentSessions}</span>
                  </div>
                </div>
              )}

              {/* Progress Bar & Counter */}
              <div className="space-y-2">
                <div className="flex justify-between text-xs font-semibold text-slate-600 dark:text-slate-300">
                  <span className="flex items-center gap-1.5 truncate">
                    <ArrowPathIcon className="w-3.5 h-3.5 animate-spin text-indigo-500" />
                    {progress.message || 'Syncing...'}
                  </span>
                  <span>{percent}%</span>
                </div>

                <div className="w-full h-3 overflow-hidden bg-slate-100 dark:bg-slate-800 rounded-full">
                  <div
                    className="h-full bg-linear-to-r from-indigo-500 to-purple-600 transition-all duration-300 ease-out rounded-full"
                    style={{ width: `${percent}%` }}
                  />
                </div>

                <div className="flex justify-between text-xs text-slate-400">
                  <span>
                    {progress.completed} of {progress.total || summary?.total || 0} records synced
                  </span>
                  {estimatedSeconds > 0 && progress.stage !== 'completed' && (
                    <span>Est. ~{estimatedSeconds}s remaining</span>
                  )}
                </div>
              </div>

              {/* Informative Guidance & Close Anyway Button */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  The app will close automatically once finished.
                </p>

                <button
                  type="button"
                  onClick={handleCloseAnyway}
                  className="w-full sm:w-auto px-4 py-2 text-xs font-semibold text-rose-600 hover:text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl transition-colors shrink-0 flex items-center justify-center gap-1.5"
                >
                  <XMarkIcon className="w-4 h-4" />
                  Close Anyway
                </button>
              </div>
            </div>
          ) : (
            /* OFFLINE WITH UNSYNCED DATA STATE */
            <div className="space-y-6">
              <div className="flex items-start gap-4">
                <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 shrink-0">
                  <ExclamationTriangleIcon className="w-8 h-8" />
                </div>

                <div className="flex-1">
                  <h3 className="text-xl font-bold text-slate-900 dark:text-white">
                    Unsynced Changes Detected
                  </h3>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    You have <span className="font-semibold text-slate-800 dark:text-slate-200">{summary?.total || 0} records</span> stored locally that have not synced to the cloud.
                  </p>
                </div>
              </div>

              {/* Offline Explanation Card */}
              <div className="p-4 border rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border-amber-200/80 dark:border-amber-800/50 text-amber-900 dark:text-amber-200 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <InformationCircleIcon className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>No Internet Connection</span>
                </div>
                <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-300">
                  Your data is <strong>safely saved on this computer</strong>. When you next launch the app with internet access:
                </p>
                <div className="p-2.5 bg-white/80 dark:bg-slate-900/80 rounded-lg border border-amber-200 dark:border-amber-800/60 text-xs text-slate-700 dark:text-slate-300 font-medium">
                  📌 Go to <span className="font-bold text-indigo-600 dark:text-indigo-400">Patient Records</span> and click the <span className="font-bold text-indigo-600 dark:text-indigo-400">Cloud Sync</span> button to upload your changes.
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col-reverse sm:flex-row items-center justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={handleRetryConnection}
                  disabled={isRetrying}
                  className="w-full sm:w-auto px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl transition-colors flex items-center justify-center gap-1.5"
                >
                  <WifiIcon className={`w-4 h-4 ${isRetrying ? 'animate-pulse' : ''}`} />
                  {isRetrying ? 'Checking Network...' : 'Retry Connection'}
                </button>

                <button
                  type="button"
                  onClick={handleCloseAnyway}
                  className="w-full sm:w-auto px-5 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 rounded-xl shadow-md transition-all flex items-center justify-center gap-1.5"
                >
                  <XMarkIcon className="w-4 h-4" />
                  Close Anyway
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ShutdownSyncModal;
