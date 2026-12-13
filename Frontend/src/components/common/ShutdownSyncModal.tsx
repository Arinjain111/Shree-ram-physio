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
        const connected = Boolean(data.isConnected);
        setIsConnected(connected);
        setSummary(data.summary || null);
        setProgress({
          stage: data.errorMessage ? 'error' : (connected ? 'uploading' : 'preparing'),
          completed: 0,
          total: data.summary?.total || 0,
          message: data.errorMessage || (connected ? 'Connecting to cloud database...' : 'Offline'),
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
        // Trigger manual sync and exit once complete; on failure, return to Retry view
        const syncRes = await window.electronAPI.invoke('sync-now') as { success?: boolean; error?: string };
        if (syncRes?.success) {
          setTimeout(() => {
            void window.electronAPI?.invoke('force-close-app');
          }, 600);
        } else {
          setIsConnected(false);
          setProgress(prev => ({
            ...prev,
            stage: 'error',
            message: syncRes?.error || 'Synchronization failed. Please retry or close anyway.',
          }));
        }
      } else {
        setIsConnected(false);
      }
    } catch {
      setIsConnected(false);
      setProgress(prev => ({
        ...prev,
        stage: 'error',
        message: 'Synchronization failed. Please retry or close anyway.',
      }));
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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="relative w-full max-w-lg overflow-hidden bg-white border border-slate-200 shadow-2xl rounded-3xl animate-in zoom-in-95 duration-150">
        {/* Accent Header Banner */}
        <div className={`h-1.5 w-full ${isConnected ? 'bg-linear-to-r from-indigo-500 to-indigo-600' : 'bg-linear-to-r from-amber-400 to-amber-500'}`} />

        <div className="p-6 sm:p-7">
          {isConnected ? (
            /* ONLINE SYNCING STATE */
            <div className="space-y-6">
              <div className="flex items-start gap-4">
                <div className={`flex items-center justify-center w-12 h-12 rounded-2xl shrink-0 shadow-2xs border ${
                  progress.stage === 'completed'
                    ? 'bg-emerald-50 border-emerald-100 text-emerald-600'
                    : 'bg-indigo-50 border-indigo-100 text-indigo-600'
                }`}>
                  {progress.stage === 'completed' ? (
                    <CheckCircleIcon className="w-6 h-6 animate-bounce" />
                  ) : (
                    <CloudArrowUpIcon className="w-6 h-6 animate-pulse" />
                  )}
                </div>

                <div className="flex-1 min-w-0 pt-0.5">
                  <h3 className="text-xl font-bold text-slate-900 leading-tight">
                    {progress.stage === 'completed' ? 'Sync Complete!' : 'Syncing Data Before Exit...'}
                  </h3>
                  <p className="mt-1 text-sm text-slate-500 leading-relaxed">
                    {progress.stage === 'completed'
                      ? 'All changes backed up. Closing application...'
                      : 'Saving your latest clinic records and invoices to the cloud.'}
                  </p>
                </div>
              </div>

              {/* Pending Records Breakdown Badges */}
              {summary && summary.total > 0 && (
                <div className="grid grid-cols-4 gap-2 p-3 border rounded-2xl bg-slate-50 border-slate-200/80 text-center">
                  <div className="p-1">
                    <span className="block text-xs font-medium text-slate-500">Invoices</span>
                    <span className="text-sm font-bold text-slate-900">{summary.invoices}</span>
                  </div>
                  <div className="p-1 border-l border-slate-200">
                    <span className="block text-xs font-medium text-slate-500">Patients</span>
                    <span className="text-sm font-bold text-slate-900">{summary.patients}</span>
                  </div>
                  <div className="p-1 border-l border-slate-200">
                    <span className="block text-xs font-medium text-slate-500">Treatments</span>
                    <span className="text-sm font-bold text-slate-900">{summary.treatments}</span>
                  </div>
                  <div className="p-1 border-l border-slate-200">
                    <span className="block text-xs font-medium text-slate-500">Sessions</span>
                    <span className="text-sm font-bold text-slate-900">{summary.treatmentSessions}</span>
                  </div>
                </div>
              )}

              {/* Progress Bar & Counter */}
              <div className="space-y-2">
                <div className="flex justify-between text-xs font-semibold text-slate-600">
                  <span className="flex items-center gap-1.5 truncate">
                    <ArrowPathIcon className="w-3.5 h-3.5 animate-spin text-indigo-500" />
                    {progress.message || 'Syncing...'}
                  </span>
                  <span className="font-mono text-indigo-600 font-bold">{percent}%</span>
                </div>

                <div className="w-full h-2.5 overflow-hidden bg-slate-100 rounded-full">
                  <div
                    className="h-full bg-linear-to-r from-indigo-500 to-indigo-600 transition-all duration-300 ease-out rounded-full"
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
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-slate-100">
                <p className="text-xs text-slate-500">
                  The app will close automatically once finished.
                </p>

                <button
                  type="button"
                  onClick={handleCloseAnyway}
                  className="w-full sm:w-auto px-4 py-2 text-xs font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50 border border-rose-200 rounded-xl transition-colors shrink-0 flex items-center justify-center gap-1.5 shadow-2xs"
                >
                  <XMarkIcon className="w-4 h-4" />
                  Close Anyway
                </button>
              </div>
            </div>
          ) : (
            /* OFFLINE WITH UNSYNCED DATA STATE */
            <div className="space-y-5">
              <div className="flex items-start gap-4">
                <div className="flex items-center justify-center w-12 h-12 rounded-2xl bg-amber-50 border border-amber-100 text-amber-600 shadow-2xs shrink-0">
                  <ExclamationTriangleIcon className="w-6 h-6" />
                </div>

                <div className="flex-1 min-w-0 pt-0.5">
                  <h3 className="text-xl font-bold text-slate-900 leading-tight">
                    Unsynced Changes Detected
                  </h3>
                  <p className="mt-1 text-sm text-slate-500 leading-relaxed">
                    You have <span className="font-semibold text-slate-800">{summary?.total || 0} records</span> stored locally that have not synced to the cloud.
                  </p>
                </div>
              </div>

              {/* Offline Explanation Card */}
              <div className="p-4 border rounded-2xl bg-amber-50/70 border-amber-200/80 text-amber-900 space-y-2.5">
                <div className="flex items-center gap-2 text-sm font-bold text-amber-900">
                  <InformationCircleIcon className="w-5 h-5 text-amber-600 shrink-0" />
                  <span>{progress.stage === 'error' ? 'Cloud Sync Failed' : 'No Internet Connection'}</span>
                </div>
                <p className="text-xs leading-relaxed text-amber-800">
                  {progress.stage === 'error' && progress.message ? (
                    <span className="block mb-1.5 font-medium text-rose-700">{progress.message}</span>
                  ) : null}
                  Your data is <strong>safely saved on this computer</strong>. When you next launch the app with internet access:
                </p>
                <div className="p-3 bg-white rounded-xl border border-amber-200/70 text-xs text-slate-700 font-medium shadow-2xs leading-relaxed">
                  📌 Go to <span className="font-bold text-indigo-600">Patient Records</span> and click the <span className="font-bold text-indigo-600">Cloud Sync</span> button to upload your changes.
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col-reverse sm:flex-row items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleCloseAnyway}
                  className="w-full sm:w-auto px-4 py-2.5 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl transition-colors flex items-center justify-center gap-1.5 shadow-2xs"
                >
                  <XMarkIcon className="w-4 h-4 text-slate-400" />
                  Close Anyway
                </button>

                <button
                  type="button"
                  onClick={handleRetryConnection}
                  disabled={isRetrying}
                  className="w-full sm:w-auto px-5 py-2.5 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 shadow-sm shadow-indigo-600/20 rounded-xl transition-all flex items-center justify-center gap-1.5 disabled:opacity-75 disabled:cursor-wait"
                >
                  <WifiIcon className={`w-4 h-4 ${isRetrying ? 'animate-pulse' : ''}`} />
                  {isRetrying ? 'Checking Network...' : 'Retry Connection'}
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
