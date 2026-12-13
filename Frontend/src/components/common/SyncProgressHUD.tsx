import React, { useEffect, useState, useMemo } from 'react';
import {
  ArrowPathIcon,
  CloudArrowUpIcon,
  CheckCircleIcon,
  ExclamationCircleIcon,
  DocumentTextIcon,
  UsersIcon,
  SparklesIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';

export interface SyncProgressData {
  stage: 'preparing' | 'uploading' | 'downloading' | 'processing' | 'completed' | 'error';
  completed: number;
  total: number;
  message: string;
  percent?: number;
}

const SyncProgressHUD: React.FC = () => {
  const [isVisible, setIsVisible] = useState(false);
  const [isDismissed, setIsDismissed] = useState(false);
  const [progress, setProgress] = useState<SyncProgressData>({
    stage: 'preparing',
    completed: 0,
    total: 0,
    message: 'Initializing cloud sync...',
    percent: 5,
  });

  useEffect(() => {
    let dismissTimer: NodeJS.Timeout | undefined;

    // 1. Instant trigger from renderer UI when user clicks "Cloud Sync"
    const handleSyncStarted = (e: CustomEvent<any>) => {
      if (dismissTimer) clearTimeout(dismissTimer);
      setProgress({
        stage: 'preparing',
        completed: 0,
        total: 0,
        message: e.detail?.message || 'Connecting to cloud database...',
        percent: 8,
      });
      setIsVisible(true);
      setIsDismissed(false);
    };

    // 2. Failure trigger from renderer UI or IPC
    const handleSyncFailed = (e: CustomEvent<any>) => {
      const errMsg = e.detail?.message || 'Sync failed';
      setProgress({
        stage: 'error',
        completed: 0,
        total: 0,
        message: errMsg,
        percent: 100,
      });
      setIsVisible(true);
      setIsDismissed(false);

      if (dismissTimer) clearTimeout(dismissTimer);
      dismissTimer = setTimeout(() => {
        setIsVisible(false);
      }, 4000);
    };

    window.addEventListener('sync-started' as any, handleSyncStarted);
    window.addEventListener('sync-failed' as any, handleSyncFailed);

    // 3. Electron IPC progress stream
    let cleanupProgress: (() => void) | undefined;
    let cleanupCompleted: (() => void) | undefined;
    let cleanupFailed: (() => void) | undefined;

    if (window.electronAPI) {
      cleanupProgress = window.electronAPI.on('sync-progress', (data: any) => {
        if (data) {
          setProgress(data);
          setIsVisible(true);
          setIsDismissed(false);

          if (dismissTimer) clearTimeout(dismissTimer);

          if (data.stage === 'completed') {
            dismissTimer = setTimeout(() => {
              setIsVisible(false);
            }, 1800);
          } else if (data.stage === 'error') {
            dismissTimer = setTimeout(() => {
              setIsVisible(false);
            }, 4000);
          } else {
            // Safety watchdog: auto-hide if no updates within 60s (covers Azure F1 cold starts)
            dismissTimer = setTimeout(() => {
              setIsVisible(false);
            }, 60000);
          }
        }
      });

      cleanupCompleted = window.electronAPI.on('sync-completed', () => {
        setProgress(prev => ({
          ...prev,
          stage: 'completed',
          percent: 100,
          message: 'All data synchronized successfully!',
        }));
        setIsVisible(true);
        if (dismissTimer) clearTimeout(dismissTimer);
        dismissTimer = setTimeout(() => {
          setIsVisible(false);
        }, 1800);
      });

      cleanupFailed = window.electronAPI.on('sync-failed', (data: any) => {
        const errMsg = data?.message || 'Cloud sync failed';
        setProgress({
          stage: 'error',
          completed: 0,
          total: 0,
          message: errMsg,
          percent: 100,
        });
        setIsVisible(true);
        if (dismissTimer) clearTimeout(dismissTimer);
        dismissTimer = setTimeout(() => {
          setIsVisible(false);
        }, 4000);
      });
    }

    return () => {
      if (dismissTimer) clearTimeout(dismissTimer);
      window.removeEventListener('sync-started' as any, handleSyncStarted);
      window.removeEventListener('sync-failed' as any, handleSyncFailed);
      if (cleanupProgress) cleanupProgress();
      if (cleanupCompleted) cleanupCompleted();
      if (cleanupFailed) cleanupFailed();
    };
  }, []);

  const percent = useMemo(() => {
    if (progress.percent !== undefined) return progress.percent;
    if (!progress.total || progress.total === 0) return 15;
    const p = Math.round((progress.completed / progress.total) * 100);
    return Math.min(100, Math.max(10, p));
  }, [progress]);

  const isCompleted = progress.stage === 'completed';
  const isError = progress.stage === 'error';

  const entityBadge = useMemo(() => {
    if (isError) {
      return {
        label: 'Sync Error',
        icon: <ExclamationCircleIcon className="w-3.5 h-3.5 text-rose-600" />,
        bg: 'bg-rose-50 text-rose-700 border-rose-100',
      };
    }
    const msg = (progress.message || '').toLowerCase();
    if (msg.includes('invoice')) {
      return {
        label: 'Invoices',
        icon: <DocumentTextIcon className="w-3.5 h-3.5 text-indigo-600" />,
        bg: 'bg-indigo-50 text-indigo-700 border-indigo-100',
      };
    }
    if (msg.includes('patient')) {
      return {
        label: 'Patients',
        icon: <UsersIcon className="w-3.5 h-3.5 text-purple-600" />,
        bg: 'bg-purple-50 text-purple-700 border-purple-100',
      };
    }
    if (msg.includes('preset')) {
      return {
        label: 'Presets',
        icon: <SparklesIcon className="w-3.5 h-3.5 text-amber-600" />,
        bg: 'bg-amber-50 text-amber-700 border-amber-100',
      };
    }
    return {
      label: 'Cloud Sync',
      icon: <CloudArrowUpIcon className="w-3.5 h-3.5 text-blue-600" />,
      bg: 'bg-blue-50 text-blue-700 border-blue-100',
    };
  }, [progress.message, isError]);

  if (!isVisible || isDismissed) return null;

  return (
    <aside
      aria-label="Cloud Sync Progress"
      className="fixed bottom-6 right-6 z-50 max-w-sm w-full bg-white/98 backdrop-blur-lg border border-slate-200/90 rounded-2xl shadow-2xl shadow-indigo-950/10 p-4 transition-all duration-300 animate-in fade-in slide-in-from-bottom-3"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-2">
          <div className={`p-1.5 rounded-lg ${
            isError
              ? 'bg-rose-50 text-rose-600'
              : isCompleted
                ? 'bg-emerald-50 text-emerald-600'
                : 'bg-indigo-50 text-indigo-600'
          }`}>
            {isError ? (
              <ExclamationCircleIcon className="w-4 h-4 text-rose-600" />
            ) : isCompleted ? (
              <CheckCircleIcon className="w-4 h-4 text-emerald-600" />
            ) : (
              <ArrowPathIcon className="w-4 h-4 text-indigo-600 animate-spin" />
            )}
          </div>
          <div>
            <h4 className="text-xs font-bold text-slate-800">
              {isError ? 'Sync Failed' : isCompleted ? 'Sync Completed' : 'Cloud Sync Running'}
            </h4>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border ${entityBadge.bg}`}>
                {entityBadge.icon}
                {entityBadge.label}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className={`text-xs font-bold font-mono ${isError ? 'text-rose-600' : 'text-indigo-600'}`}>
            {percent}%
          </span>
          <button
            type="button"
            onClick={() => setIsDismissed(true)}
            className="p-1 text-slate-400 hover:text-slate-600 rounded-md hover:bg-slate-100 transition-colors"
            title="Close"
          >
            <XMarkIcon className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Progress Detail Message */}
      <div className={`rounded-xl p-2 border mb-2.5 ${
        isError ? 'bg-rose-50/80 border-rose-100 text-rose-800' : 'bg-slate-50/80 border-slate-100 text-slate-700'
      }`}>
        <p className="text-xs font-medium leading-snug wrap-break-words">
          {progress.message || 'Processing records...'}
        </p>
      </div>

      {/* Progress Track */}
      <div className="w-full h-2 overflow-hidden bg-slate-100 rounded-full">
        <div
          className={`h-full transition-all duration-300 ease-out rounded-full ${
            isError
              ? 'bg-rose-500'
              : isCompleted
                ? 'bg-emerald-500'
                : 'bg-linear-to-r from-indigo-500 to-indigo-600'
          }`}
          style={{ width: `${percent}%` }}
        />
      </div>

      {/* Counter Footer */}
      {!isCompleted && !isError && (
        <div className="flex justify-between items-center mt-2 text-[11px] text-slate-500 font-medium">
          <span>{progress.total > 0 ? `${progress.completed} of ${progress.total} records` : 'Communicating with cloud...'}</span>
          <span className="text-indigo-600 flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-indigo-600 animate-ping inline-block"></span>
            Live
          </span>
        </div>
      )}
    </aside>
  );
};

export default SyncProgressHUD;
