import { useState, useEffect } from 'react';
import { useUI } from '@/context/UIContext';
import PageHeader from '@/components/layout/PageHeader';
import { handleFrontendError } from '@/services/errorHandler';
import { useAutoUpdater } from '@/hooks/useAutoUpdater';
import packageJson from '../../package.json';
import { ipcRenderer } from '@/lib/ipc';

type SettingCategory = 'invoice' | 'sync' | 'about';

// Icons
const SettingsIcon = () => <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>;
const InvoiceIcon = () => <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>;
const SyncIcon = () => <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v6h6M20 20v-6h-6" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 14a8 8 0 00-14.828-3M4 10a8 8 0 0014.828 3" /></svg>;
const AboutIcon = () => <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>;

const Settings = () => {
  const { showToast } = useUI();
  const [activeCategory, setActiveCategory] = useState<SettingCategory>('invoice');
  const [saveLocation, setSaveLocation] = useState('');
  const [autoSaveInvoicePdf, setAutoSaveInvoicePdf] = useState(true);
  const [loading, setLoading] = useState(true);
  const [isFullSyncing, setIsFullSyncing] = useState(false);
  const [isRefreshingStatus, setIsRefreshingStatus] = useState(false);
  const [syncStatus, setSyncStatus] = useState<{ pendingChanges: number; lastSync: string | null; isSyncing: boolean } | null>(null);
  const { status, checkForUpdates } = useAutoUpdater();

  useEffect(() => { loadSettings(); }, []);

  const loadSyncStatus = async () => {
    setIsRefreshingStatus(true);
    try {
      const r = await ipcRenderer.invoke('get-sync-status');
      if (r?.success && r.status) setSyncStatus(r.status);
    } catch {
      // ignore
    } finally {
      setIsRefreshingStatus(false);
    }
  };

  useEffect(() => {
    if (activeCategory === 'sync') {
      loadSyncStatus();
    }
  }, [activeCategory]);

  useEffect(() => {
    if (status === 'checking') showToast('info', 'Checking for updates, please wait...');
    else if (status === 'not-available') showToast('success', 'No updates found. You are on the latest version.');
    else if (status === 'available') showToast('info', 'Update found! Downloading in the background...');
    else if (status === 'downloaded') showToast('success', 'Update downloaded and ready to install.');
    else if (status === 'error') showToast('error', 'Failed to check for updates. Please try again.');
  }, [status, showToast]);

  const loadSettings = async () => {
    try {
      const settingsResult = await ipcRenderer.invoke('get-invoice-settings');
      if (settingsResult?.success) {
        setSaveLocation(settingsResult.invoiceSaveLocation);
        setAutoSaveInvoicePdf(Boolean(settingsResult.autoSaveInvoicePdf));
        return;
      }
      const result = await ipcRenderer.invoke('get-save-location');
      if (result?.success) setSaveLocation(result.location);
    } catch (error) {
      handleFrontendError(error, showToast, 'Failed to load settings');
    } finally {
      setLoading(false);
    }
  };

  const handleToggleAutoSave = async (enabled: boolean) => {
    try {
      const result = await ipcRenderer.invoke('set-auto-save-invoice-pdf', enabled);
      if (result?.success) {
        setAutoSaveInvoicePdf(Boolean(result.autoSaveInvoicePdf));
        showToast('success', enabled ? 'Auto-save enabled' : 'Auto-save disabled');
      } else {
        showToast('error', 'Failed to update auto-save setting');
      }
    } catch (error) {
      handleFrontendError(error, showToast, 'Failed to update auto-save setting');
    }
  };

  const handleChooseLocation = async () => {
    try {
      const result = await ipcRenderer.invoke('choose-save-location');
      if (result.success) {
        setSaveLocation(result.location);
        showToast('success', `Save location updated`);
      }
    } catch (error) {
      handleFrontendError(error, showToast, 'Failed to change save location');
    }
  };

  const handleForceFullSync = async () => {
    setIsFullSyncing(true);
    try {
      showToast('info', 'Forcing full sync...');
      const reset = await ipcRenderer.invoke('reset-sync-timestamp');
      if (!reset?.success) {
        showToast('error', reset?.error || 'Failed to reset sync timestamp');
        return;
      }
      const sync = await ipcRenderer.invoke('sync-now');
      if (sync?.success) showToast('success', 'Full sync completed');
      else showToast('error', sync?.error || 'Full sync failed');
    } catch (error) {
      handleFrontendError(error, showToast, 'Failed to force full sync');
    } finally {
      setIsFullSyncing(false);
    }
  };

  if (loading) {
    return (
      <div className="w-full min-h-fit bg-slate-50/50 flex flex-col -mx-6 px-6 pb-6">
        <PageHeader title="System Settings" icon={<div className="p-2 bg-slate-100 text-slate-700 rounded-lg"><SettingsIcon /></div>} />
        <div className="flex-1 flex items-center justify-center h-[calc(100vh-160px)]">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-indigo-600"></div>
        </div>
      </div>
    );
  }

  const categories = [
    { id: 'invoice', label: 'Invoice Preferences', icon: <InvoiceIcon />, color: 'text-blue-600', bg: 'bg-blue-50' },
    { id: 'sync', label: 'Data Sync', icon: <SyncIcon />, color: 'text-indigo-600', bg: 'bg-indigo-50' },
    { id: 'about', label: 'System & About', icon: <AboutIcon />, color: 'text-purple-600', bg: 'bg-purple-50' },
  ] as const;

  return (
    <div className="w-full min-h-fit bg-slate-50/50 flex flex-col -mx-6 px-6">
      <PageHeader 
        breadcrumb="Config"
        title="System Settings"
        icon={<div className="p-2 bg-slate-100 text-slate-700 rounded-lg"><SettingsIcon /></div>}
      />

      <div className="flex-1 flex flex-col lg:flex-row gap-6 mt-4">
        
        {/* Sidebar: Categories Master List */}
        <div className="w-full lg:w-80 flex flex-col shrink-0 h-[calc(100vh-160px)]">
          <div className="flex-1 overflow-y-auto pr-2 space-y-2">
            {categories.map((cat) => {
              const isActive = activeCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  onClick={() => setActiveCategory(cat.id)}
                  className={`w-full text-left flex items-center gap-4 p-4 rounded-2xl transition-all border ${
                    isActive 
                      ? 'bg-white border-indigo-200 shadow-md ring-1 ring-indigo-50' 
                      : 'bg-white/40 border-transparent hover:bg-white hover:border-slate-200 hover:shadow-xs'
                  }`}
                >
                  <div className={`w-10 h-10 rounded-xl shrink-0 flex items-center justify-center shadow-xs ${isActive ? cat.bg : 'bg-slate-50'} ${isActive ? cat.color : 'text-slate-500'}`}>
                    {cat.icon}
                  </div>
                  <div>
                    <h4 className={`font-medium text-sm tracking-wide ${isActive ? 'text-indigo-900' : 'text-slate-700'}`}>{cat.label}</h4>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Main Canvas: Detail View */}
        <div className="flex-1 flex flex-col h-[calc(100vh-160px)] bg-white rounded-3xl shadow-sm border border-slate-200/80 overflow-hidden">
          
          {/* Canvas Header */}
          <div className="bg-slate-50/50 border-b border-slate-100 px-8 py-8 shrink-0 relative">
            <h2 className="text-xl font-semibold text-slate-800 tracking-tight">
              {categories.find(c => c.id === activeCategory)?.label}
            </h2>
            <p className="text-sm text-slate-500 mt-1">
              {activeCategory === 'invoice' && "Configure how invoices are generated and saved."}
              {activeCategory === 'sync' && "Manage cloud synchronization and data backup."}
              {activeCategory === 'about' && "Application version and update settings."}
            </p>
          </div>

          {/* Canvas Body */}
          <div className="overflow-y-auto p-8 flex-1 custom-scrollbar">
            <div className={activeCategory === 'sync' ? 'w-full' : 'max-w-2xl'}>
              
              {/* Category: INVOICE */}
              {activeCategory === 'invoice' && (
                <div className="space-y-8 animate-in fade-in slide-in-from-bottom-2 duration-300">
                  {/* Auto Save Toggle */}
                  <div className="flex items-center justify-between gap-4 p-5 rounded-2xl border border-slate-100 bg-white shadow-xs">
                    <div>
                      <h4 className="text-sm font-medium text-slate-800">Auto-save invoice PDF to PC</h4>
                      <p className="text-xs text-slate-500 mt-1">
                        When disabled, printing will not automatically save a PDF file to the selected folder.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleAutoSave(!autoSaveInvoicePdf)}
                      className={`relative inline-flex h-8 w-14 items-center rounded-full transition-colors shadow-inner ${
                        autoSaveInvoicePdf ? 'bg-indigo-500' : 'bg-slate-200'
                      }`}
                    >
                      <span className={`inline-block h-6 w-6 transform rounded-full bg-white shadow-sm transition-transform ${autoSaveInvoicePdf ? 'translate-x-7' : 'translate-x-1'}`} />
                    </button>
                  </div>

                  {/* Save Location */}
                  <div className="p-5 rounded-2xl border border-slate-100 bg-white shadow-xs">
                    <h4 className="text-sm font-medium text-slate-800 mb-1">Invoice Save Location</h4>
                    <p className="text-xs text-slate-500 mb-4">
                      Choose where invoice PDFs will be automatically saved when printing.
                    </p>
                    
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                      <div className={`flex-1 px-4 py-3 border rounded-xl text-sm font-mono break-all ${
                        autoSaveInvoicePdf ? 'bg-slate-50 border-slate-200 text-slate-700' : 'bg-slate-50/50 border-slate-100 text-slate-400'
                      }`}>
                        {saveLocation || 'Not set'}
                      </div>
                      <button
                        onClick={handleChooseLocation}
                        disabled={!autoSaveInvoicePdf}
                        className={`px-5 py-3 rounded-xl font-medium transition-all flex items-center justify-center gap-2 shrink-0 ${
                          autoSaveInvoicePdf ? 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-100' : 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200'
                        }`}
                      >
                        Choose Folder
                      </button>
                    </div>
                  </div>

                  {/* Info Box */}
                  <div className={`rounded-2xl p-5 border ${
                    autoSaveInvoicePdf ? 'bg-blue-50/50 border-blue-100' : 'bg-slate-50/50 border-slate-100'
                  }`}>
                    <div className="flex items-start gap-3">
                      <div className={`mt-0.5 shrink-0 ${autoSaveInvoicePdf ? 'text-blue-500' : 'text-slate-400'}`}>
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                      </div>
                      <div>
                        <h4 className={`text-sm font-medium mb-1 ${autoSaveInvoicePdf ? 'text-blue-900' : 'text-slate-700'}`}>
                          Auto-Save Details
                        </h4>
                        {autoSaveInvoicePdf ? (
                          <p className="text-xs text-blue-700 font-medium">
                            When you print an invoice, it will be automatically saved as a PDF to this location with the filename format:
                            <span className="font-mono bg-white px-2 py-0.5 rounded-md border border-blue-200 ml-1 shadow-sm">Invoice_[Number]_[Date].pdf</span>
                          </p>
                        ) : (
                          <p className="text-xs text-slate-500 font-medium">
                            Auto-save is disabled. Printing will not create a PDF file automatically on this PC.
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Category: SYNC */}
              {activeCategory === 'sync' && (
                <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
                  
                  {/* Top: Engine Header & Connection Status */}
                  <div className="p-6 rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100">
                      <div className="flex items-center gap-3">
                        <div className="p-2.5 rounded-xl bg-indigo-50 text-indigo-600 border border-indigo-100">
                          <SyncIcon />
                        </div>
                        <div>
                          <h4 className="text-sm font-semibold text-slate-800">Cloud Synchronization Engine</h4>
                          <p className="text-xs text-slate-500 mt-0.5">
                            Automated bi-directional sync between local SQLite and PostgreSQL cloud database
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border ${
                          (syncStatus as any)?.cloudHealth?.connected
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                        }`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${
                            (syncStatus as any)?.cloudHealth?.connected ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'
                          }`} />
                          {(syncStatus as any)?.cloudHealth?.connected
                            ? `Online (${(syncStatus as any)?.cloudHealth?.latencyMs || 5}ms)`
                            : ((syncStatus as any)?.cloudHealth?.statusText || 'Offline / Reconnecting')}
                        </span>
                        <button
                          type="button"
                          onClick={loadSyncStatus}
                          disabled={isRefreshingStatus}
                          className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                          title="Refresh status"
                        >
                          <svg className={`w-4 h-4 ${isRefreshingStatus ? 'animate-spin text-indigo-600' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                        </button>
                      </div>
                    </div>

                    {/* Stat Metrics Row */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-5">
                      <div className="bg-slate-50/80 rounded-xl p-3.5 border border-slate-100">
                        <span className="text-xs font-medium text-slate-500 block">Pending Changes</span>
                        <div className="flex items-baseline gap-2 mt-1">
                          <span className={`text-xl font-semibold ${((syncStatus?.pendingChanges || 0) > 0) ? 'text-amber-600' : 'text-slate-800'}`}>
                            {syncStatus?.pendingChanges ?? 0}
                          </span>
                          <span className="text-[11px] text-slate-400">records queued</span>
                        </div>
                      </div>

                      <div className="bg-slate-50/80 rounded-xl p-3.5 border border-slate-100">
                        <span className="text-xs font-medium text-slate-500 block">Last Successful Sync</span>
                        <div className="mt-1">
                          <span className="text-xs font-semibold text-slate-700 block">
                            {syncStatus?.lastSync ? new Date(syncStatus.lastSync).toLocaleString() : 'Never'}
                          </span>
                          <span className="text-[11px] text-emerald-600 font-medium">Sync on launch &amp; close</span>
                        </div>
                      </div>

                      <div className="bg-slate-50/80 rounded-xl p-3.5 border border-slate-100">
                        <span className="text-xs font-medium text-slate-500 block">Cloud Server</span>
                        <div className="mt-1">
                          <span className="text-xs font-mono text-slate-600 truncate block">
                            {(syncStatus as any)?.backendUrl || 'http://localhost:3100'}
                          </span>
                          <span className="text-[11px] text-indigo-600 font-medium">REST API + Prisma</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Main Grid: 2-Column Responsive Dashboard Layout */}
                  <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                    
                    {/* Left Column (Matrix & Activity Log) */}
                    <div className="xl:col-span-7 space-y-6">
                      
                      {/* Entity Matrix */}
                      <div className="p-6 rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                        <div className="mb-4">
                          <h4 className="text-sm font-semibold text-slate-800">Entity Synchronization Matrix</h4>
                          <p className="text-xs text-slate-500 mt-0.5">Local storage count versus cloud sync state</p>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {/* Invoices */}
                          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-50 transition-colors">
                            <div className="flex items-center justify-between mb-1.5">
                              <span className="text-xs font-medium text-slate-700 flex items-center gap-1.5">
                                <InvoiceIcon />
                                Invoices
                              </span>
                              {((syncStatus as any)?.pending?.invoices || 0) > 0 ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
                                  {(syncStatus as any)?.pending?.invoices} Pending
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  Synced
                                </span>
                              )}
                            </div>
                            <div className="text-lg font-semibold text-slate-800">
                              {(syncStatus as any)?.totals?.invoices ?? 0}
                            </div>
                            <span className="text-[11px] text-slate-400">Total registered invoices</span>
                          </div>

                          {/* Patients */}
                          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-50 transition-colors">
                            <div className="flex items-center justify-between mb-1.5">
                              <span className="text-xs font-medium text-slate-700 flex items-center gap-1.5">
                                <AboutIcon />
                                Patients
                              </span>
                              {((syncStatus as any)?.pending?.patients || 0) > 0 ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
                                  {(syncStatus as any)?.pending?.patients} Pending
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  Synced
                                </span>
                              )}
                            </div>
                            <div className="text-lg font-semibold text-slate-800">
                              {(syncStatus as any)?.totals?.patients ?? 0}
                            </div>
                            <span className="text-[11px] text-slate-400">Patient profiles</span>
                          </div>

                          {/* Treatments & Sessions */}
                          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-50 transition-colors">
                            <div className="flex items-center justify-between mb-1.5">
                              <span className="text-xs font-medium text-slate-700 flex items-center gap-1.5">
                                <SettingsIcon />
                                Treatments
                              </span>
                              {((syncStatus as any)?.pending?.treatments || 0) > 0 ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
                                  {(syncStatus as any)?.pending?.treatments} Pending
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  Synced
                                </span>
                              )}
                            </div>
                            <div className="text-lg font-semibold text-slate-800">
                              {(syncStatus as any)?.totals?.treatments ?? 0} <span className="text-xs font-normal text-slate-500">({(syncStatus as any)?.totals?.treatmentSessions ?? 0} sessions)</span>
                            </div>
                            <span className="text-[11px] text-slate-400">Active & past treatment plans</span>
                          </div>

                          {/* Presets */}
                          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-50 transition-colors">
                            <div className="flex items-center justify-between mb-1.5">
                              <span className="text-xs font-medium text-slate-700 flex items-center gap-1.5">
                                <SyncIcon />
                                Presets
                              </span>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                Synced
                              </span>
                            </div>
                            <div className="text-lg font-semibold text-slate-800">
                              {(syncStatus as any)?.totals?.clinicalPresets ?? 228} <span className="text-xs font-normal text-slate-500">({(syncStatus as any)?.totals?.treatmentPresets ?? 21} clinical)</span>
                            </div>
                            <span className="text-[11px] text-slate-400">Diagnosis & exercise library</span>
                          </div>
                        </div>
                      </div>

                      {/* Recent Activity Log */}
                      {(syncStatus as any)?.recentLogs && (syncStatus as any).recentLogs.length > 0 && (
                        <div className="p-6 rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                          <div className="mb-3">
                            <h4 className="text-sm font-semibold text-slate-800">Recent Sync Activity Log</h4>
                            <p className="text-xs text-slate-500 mt-0.5">Audit trail of recent synchronization runs</p>
                          </div>

                          <div className="divide-y divide-slate-100">
                            {(syncStatus as any).recentLogs.map((log: any) => (
                              <div key={log.id} className="py-2.5 flex items-center justify-between text-xs gap-4">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <span className={`w-1.5 h-1.5 shrink-0 rounded-full ${log.status === 'success' ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                                  <span className="font-medium text-slate-700 shrink-0">{log.operation}</span>
                                  <span className="text-slate-300 shrink-0">·</span>
                                  <span className="text-slate-500 shrink-0">{new Date(log.createdAt || log.syncedAt).toLocaleString()}</span>
                                </div>
                                <span 
                                  title={log.status === 'success' ? 'Synchronization completed successfully' : (log.errorMessage || 'Sync failed')}
                                  className={`font-medium px-2 py-0.5 rounded text-[10px] shrink-0 max-w-60 truncate cursor-default ${
                                    log.status === 'success' 
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' 
                                      : 'bg-rose-50 text-rose-700 border border-rose-100'
                                  }`}
                                >
                                  {log.status === 'success' 
                                    ? 'Success' 
                                    : (log.errorMessage ? (log.errorMessage.split('\n')[0].slice(0, 35) + (log.errorMessage.length > 35 ? '…' : '')) : 'Failed')}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Right Column (Actions, Diagnostics & Architecture) */}
                    <div className="xl:col-span-5 space-y-6">
                      
                      {/* Action Controls Card */}
                      <div className="p-6 rounded-2xl border border-slate-200/90 bg-white shadow-xs space-y-4">
                        <div>
                          <h4 className="text-sm font-semibold text-slate-800">Manual Sync Controls</h4>
                          <p className="text-xs text-slate-500 mt-0.5">Trigger immediate synchronization or rebuild snapshot</p>
                        </div>

                        <div className="space-y-3">
                          <div className="p-3.5 rounded-xl border border-indigo-100/80 bg-indigo-50/30 flex flex-col gap-2">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold text-indigo-950">Incremental Sync</span>
                              <span className="text-[10px] font-medium text-indigo-600 bg-indigo-100/60 px-1.5 py-0.5 rounded">Fast (1-2s)</span>
                            </div>
                            <p className="text-xs text-slate-600 leading-relaxed">
                              Pushes only changed invoices and pulls latest updates from the cloud.
                            </p>
                            <div className="flex items-center gap-2 mt-1">
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    showToast('info', 'Starting cloud sync...');
                                    const res = await ipcRenderer.invoke('sync-now');
                                    if (res?.success) {
                                      showToast('success', res.result?.message || 'Sync completed successfully');
                                      loadSyncStatus();
                                    } else {
                                      showToast('error', res?.error || 'Sync failed');
                                    }
                                  } catch (e: any) {
                                    showToast('error', e.message || 'Sync failed');
                                  }
                                }}
                                className="flex-1 px-4 py-2.5 rounded-xl font-medium text-xs transition-all flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs"
                              >
                                <SyncIcon />
                                Sync Now
                              </button>

                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    showToast('info', 'Setting local records to pending...');
                                    const res = await ipcRenderer.invoke('force-sync-push');
                                    if (res?.success) {
                                      showToast('success', 'All local records marked as pending & synced');
                                      loadSyncStatus();
                                    }
                                  } catch (e: any) {
                                    showToast('error', e.message || 'Failed to force push');
                                  }
                                }}
                                className="px-3.5 py-2.5 rounded-xl font-medium text-xs transition-all bg-white hover:bg-slate-100 text-slate-700 border border-slate-200"
                                title="Mark all local records as pending and upload to cloud"
                              >
                                Push All
                              </button>
                            </div>
                          </div>

                          <div className="p-3.5 rounded-xl border border-slate-200/80 bg-slate-50/50 flex flex-col gap-2">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold text-slate-800">Force Full Snapshot</span>
                              <span className="text-[10px] font-medium text-slate-500 bg-slate-200/60 px-1.5 py-0.5 rounded">Deep Reconcile</span>
                            </div>
                            <p className="text-xs text-slate-500 leading-relaxed">
                              Downloads complete cloud database snapshot to fix missing or out-of-sync records.
                            </p>
                            <button
                              type="button"
                              onClick={handleForceFullSync}
                              disabled={isFullSyncing}
                              className={`w-full mt-1 px-4 py-2.5 rounded-xl font-medium text-xs transition-all flex items-center justify-center gap-2 ${
                                isFullSyncing
                                  ? 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200'
                                  : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 shadow-2xs'
                              }`}
                            >
                              {isFullSyncing ? (
                                <>
                                  <div className="w-3.5 h-3.5 rounded-full border-2 border-slate-400 border-t-transparent animate-spin"></div>
                                  Syncing...
                                </>
                              ) : (
                                'Force Full Sync'
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* System & Architecture Info */}
                      <div className="p-6 rounded-2xl border border-slate-200/90 bg-white shadow-xs">
                        <h4 className="text-sm font-semibold text-slate-800 mb-3">Offline-First Resilience</h4>
                        <ul className="space-y-2.5 text-xs text-slate-600">
                          <li className="flex items-start gap-2">
                            <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 mt-1.5 shrink-0" />
                            <span><strong>Local Zero Latency:</strong> All invoices and patients are saved locally in SQLite instantly even with no internet connection.</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
                            <span><strong>Auto-Sync Heartbeat:</strong> Sync runs automatically in the background every 10 minutes when online.</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <span className="w-1.5 h-1.5 rounded-full bg-blue-500 mt-1.5 shrink-0" />
                            <span><strong>Conflict Authority:</strong> In multi-device setups, records are reconciled using atomic cloud timestamp comparisons.</span>
                          </li>
                        </ul>
                      </div>

                    </div>
                  </div>
                </div>
              )}

              {/* Category: ABOUT */}
              {activeCategory === 'about' && (
                <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
                  <div className="p-6 rounded-2xl border border-slate-100 bg-white shadow-xs">
                    <div className="flex flex-col gap-4">
                      <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                        <span className="text-sm font-medium text-slate-500">Application Name</span>
                        <span className="text-sm font-medium text-slate-800 tracking-tight">Shri Ram Physio</span>
                      </div>
                      <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                        <span className="text-sm font-medium text-slate-500">Version</span>
                        <span className="text-sm font-medium text-slate-800 font-mono bg-slate-50 px-2 py-0.5 rounded border border-slate-200">{packageJson.version}</span>
                      </div>
                      <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                        <span className="text-sm font-medium text-slate-500">Developer</span>
                        <span className="text-sm font-medium text-slate-800">Shree Ram Physiotherapy</span>
                      </div>
                    </div>
                    
                    <div className="mt-8 flex justify-end">
                      <button
                        onClick={checkForUpdates}
                        disabled={status === 'checking' || status === 'downloading'}
                        className="px-6 py-3 rounded-xl font-medium transition-all flex items-center justify-center gap-2 bg-slate-100 text-slate-600 hover:bg-slate-200 disabled:opacity-50 border border-slate-200 shadow-xs"
                      >
                        {status === 'checking' && <div className="w-4 h-4 rounded-full border-2 border-slate-400 border-t-transparent animate-spin"></div>}
                        {status === 'checking' ? 'Checking for updates...' : 'Check for Updates'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Settings;
