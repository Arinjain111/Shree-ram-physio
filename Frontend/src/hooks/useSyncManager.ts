import { useState, useEffect, useCallback } from 'react';
import { useErrorHandler } from './useErrorHandler';
import { useLogger } from '@/utils/logger';
import { ipcRenderer } from '@/lib/ipc';

export const useSyncManager = () => {
    const { handleError } = useErrorHandler();
    const log = useLogger();

    const [isSyncing, setIsSyncing] = useState(false);
    const [lastSyncTime, setLastSyncTime] = useState<string | null>(null);
    const [syncMessage, setSyncMessage] = useState<string>('');
    const [dbStats, setDbStats] = useState<{ patients: number; invoices: number } | null>(null);

    const loadDatabaseStats = useCallback(async () => {
        try {
            const result = await ipcRenderer.invoke('get-database-stats');
            if (result.success) {
                setDbStats(result.stats);
            }
        } catch (error) {
            log.error('sync', 'Error loading database stats', { error: error instanceof Error ? error.message : String(error) });
        }
    }, []);

    const syncNow = useCallback(async () => {
        setIsSyncing(true);
        setSyncMessage('Syncing with backend...');
        window.dispatchEvent(new CustomEvent('sync-started', {
            detail: { message: 'Connecting to cloud & analyzing changes...' }
        }));
        try {
            const result = await ipcRenderer.invoke('sync-now');
            if (result.success) {
                const msg = result.result.message || 'Sync completed successfully!';
                setSyncMessage(msg);
                setLastSyncTime(result.result.lastSyncTime || new Date().toISOString());

                // Broadcast update
                window.dispatchEvent(new CustomEvent('invoices-updated'));

                // Clear message after delay
                setTimeout(() => setSyncMessage(''), 3000);
                return true;
            } else {
                // "Sync already in progress" is not a real error — just skip silently
                const errorMsg = result.error || result.result?.message || '';
                if (errorMsg.includes('already in progress')) {
                    log.debug('sync', 'Sync already in progress, skipping');
                    setSyncMessage('');
                    return true;
                }
                throw new Error(errorMsg || 'Sync failed unknown error');
            }
        } catch (error) {
            const rawMsg = error instanceof Error ? error.message : String(error);
            const userFriendlyMsg = rawMsg.startsWith('Validation failed:')
                ? rawMsg
                : rawMsg.includes('400')
                    ? 'Cloud server rejected data format. Please check invoice details.'
                    : rawMsg.includes('ECONNREFUSED') || rawMsg.includes('Network Error')
                        ? 'Unable to connect to cloud backend. Check internet or local server.'
                        : rawMsg;

            log.error('sync', 'Sync failed', { error: userFriendlyMsg });
            setSyncMessage(userFriendlyMsg);
            window.dispatchEvent(new CustomEvent('sync-failed', {
                detail: { message: userFriendlyMsg }
            }));
            handleError(userFriendlyMsg);
            setTimeout(() => setSyncMessage(''), 5000);
            return false;
        } finally {
            setIsSyncing(false);
            loadDatabaseStats();
        }
    }, [handleError, loadDatabaseStats, log]);

    // Initializer & Listeners
    useEffect(() => {
        loadDatabaseStats();

        const handleSyncCompleted = (data: any) => {
            if (data?.timestamp) setLastSyncTime(data.timestamp);
            loadDatabaseStats();
        };

        // Listen for manual syncs triggered from other components
        const handleManualSyncEvent = () => {
            loadDatabaseStats();
        };

        const cleanupSyncCompleted = ipcRenderer.on('sync-completed', handleSyncCompleted);
        window.addEventListener('invoices-updated', handleManualSyncEvent);

        return () => {
            cleanupSyncCompleted();
            window.removeEventListener('invoices-updated', handleManualSyncEvent);
        };
    }, [loadDatabaseStats]);

    return {
        isSyncing,
        syncMessage,
        lastSyncTime,
        dbStats,
        syncNow,
        refreshStats: loadDatabaseStats
    };
};
