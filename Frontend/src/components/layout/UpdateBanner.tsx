import React from 'react';
import { useAutoUpdater } from '@/hooks/useAutoUpdater';

const UpdateBanner: React.FC = () => {
  const { status, version, progress, error, installUpdate, dismissError } = useAutoUpdater();

  if (status === 'idle' || status === 'not-available') return null;

  const isError = status === 'error';
  const isDownloaded = status === 'downloaded';

  const containerClasses = isError
    ? 'bg-rose-50 border-b border-rose-200 text-rose-900'
    : isDownloaded
    ? 'bg-emerald-50 border-b border-emerald-200 text-emerald-900'
    : 'bg-indigo-50 border-b border-indigo-200 text-indigo-900';

  return (
    <div className={`w-full px-4 py-2 flex items-center justify-between text-sm shadow-xs relative z-50 ${containerClasses}`}>
      <div className="flex items-center gap-3">
        {status === 'checking' && (
          <>
            <svg className="w-4 h-4 animate-spin text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            <span className="font-medium text-xs sm:text-sm">Checking for updates...</span>
          </>
        )}
        {status === 'available' && (
          <>
            <svg className="w-4 h-4 text-indigo-600 animate-pulse" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M9 19l3 3m0 0l3-3m-3 3V10" />
            </svg>
            <span className="font-medium text-xs sm:text-sm">Version {version} is available. Preparing download...</span>
          </>
        )}
        {status === 'downloading' && (
          <>
            <svg className="w-4 h-4 text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M9 19l3 3m0 0l3-3m-3 3V10" />
            </svg>
            <div className="flex items-center gap-3">
              <span className="font-medium text-xs sm:text-sm">Downloading update {version}...</span>
              <div className="w-36 sm:w-48 h-2 bg-indigo-100 rounded-full overflow-hidden">
                <div 
                  className="h-full bg-indigo-600 transition-all duration-300 rounded-full"
                  style={{ width: `${progress?.percent || 0}%` }}
                />
              </div>
              <span className="text-indigo-600 font-mono text-xs font-bold">
                {Math.round(progress?.percent || 0)}%
              </span>
            </div>
          </>
        )}
        {status === 'downloaded' && (
          <>
            <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <span className="font-medium text-xs sm:text-sm text-emerald-900">Update {version} is ready to install!</span>
          </>
        )}
        {status === 'error' && (
          <>
            <svg className="w-4 h-4 text-rose-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <span className="text-rose-800 font-medium text-xs sm:text-sm">Update failed: {error || 'Unknown error'}</span>
          </>
        )}
      </div>

      <div className="flex items-center gap-2">
        {status === 'downloaded' && (
          <button 
            onClick={installUpdate}
            className="px-3 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition-all shadow-xs"
          >
            Restart to Update
          </button>
        )}
        {(status === 'error' || status === 'checking' || status === 'downloaded') && (
          <button onClick={dismissError} className="p-1 hover:bg-black/5 rounded-lg transition-colors group" title="Dismiss" aria-label="Dismiss">
            <svg className="w-4 h-4 text-current opacity-60 group-hover:opacity-100" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
};

export default UpdateBanner;
