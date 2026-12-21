import { useState, useEffect, useRef } from 'react';
import { useUI } from '@/context/UIContext';
import { useLogger } from '@/utils/logger';
import type { DatabaseInvoice } from '@/types/database.types';
import { InvoiceHistoryCard } from './InvoiceHistoryCard';
import { ipcRenderer } from '@/lib/ipc';
import { formatDateDDMMYYYY } from '@/utils/dateUtils';

interface PatientDetailPaneProps {
  invoices: DatabaseInvoice[] | null;
  onPrintInvoice: (invoice: DatabaseInvoice) => void;
}

export const PatientDetailPane = ({ invoices, onPrintInvoice }: PatientDetailPaneProps) => {
  const { showToast, showModal } = useUI();
  const [modalVisibleCount, setModalVisibleCount] = useState(5);
  const [expandedMap, setExpandedMap] = useState<Record<number, boolean>>({});
  const [showDeleteOptions, setShowDeleteOptions] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const deleteRef = useRef<HTMLDivElement>(null);
  const log = useLogger();

  useEffect(() => {
    setModalVisibleCount(5);
    setExpandedMap({});
  }, [invoices?.[0]?.patient?.id]);

  useEffect(() => {
    if (!showDeleteOptions) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (deleteRef.current && !deleteRef.current.contains(e.target as Node)) {
        setShowDeleteOptions(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowDeleteOptions(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showDeleteOptions]);

  if (!invoices || invoices.length === 0) {
    return (
      <div className="bg-white/60 rounded-3xl border border-slate-200/60 h-full flex flex-col items-center justify-center p-12 text-center">
        <div className="w-24 h-24 bg-slate-100 rounded-full flex items-center justify-center mb-6">
          <svg className="w-10 h-10 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
          </svg>
        </div>
        <h3 className="text-2xl font-bold text-slate-700 mb-2 tracking-tight">No Patient Selected</h3>
        <p className="text-slate-500 max-w-sm">Select a patient from the list on the left to view their complete details, medical history, and past invoices.</p>
      </div>
    );
  }

  // Sort chronologically (newest visit date first, then leading invoice number, then ID)
  const sortedInvoices = [...invoices].sort((a, b) => {
    const dateDiff = (new Date(b.date).getTime() || 0) - (new Date(a.date).getTime() || 0);
    if (dateDiff !== 0) return dateDiff;
    const numA = parseInt(a.invoiceNumber.match(/^(\d+)/)?.[1] || '0', 10);
    const numB = parseInt(b.invoiceNumber.match(/^(\d+)/)?.[1] || '0', 10);
    if (numB !== numA) return numB - numA;
    return (b.id || 0) - (a.id || 0);
  });

  const latest = sortedInvoices[0];
  const patient = latest.patient;

  const totalBilled = sortedInvoices.reduce((sum, inv) => sum + (Number(inv.total) || 0), 0);
  const totalPaid = sortedInvoices.reduce((sum, inv) => sum + (Number(inv.amountPaid ?? 0) || 0), 0);
  const anyPartialInvoices = sortedInvoices.some(inv => typeof inv.amountPaid === 'number');
  const outstanding = Math.max(0, totalBilled - totalPaid);
  const hasCloudData = !!patient.cloudId;

  const handleDelete = (target: 'local' | 'cloud' | 'both') => {
    showModal({
      type: 'danger',
      title: `Delete Patient (${target === 'both' ? 'Everywhere' : target})`,
      message: `Are you sure you want to delete this patient ${target === 'both' ? 'everywhere' : 'from ' + target}?\nThis cannot be undone.`,
      confirmText: 'Yes, Delete',
      cancelText: 'Cancel',
      onConfirm: async () => {
        setIsDeleting(true);
        try {
          const result = await ipcRenderer.invoke('delete-patient', patient.id, target);
          if (result.success) {
            showToast('success', `Patient deleted successfully (${target})`);
            window.dispatchEvent(new CustomEvent('invoices-updated'));
          } else {
            showModal({
              title: 'Delete Failed',
              message: result.error || 'Unknown error occurred',
              type: 'danger',
              confirmText: 'Close',
            });
          }
        } catch (error) {
          showToast('error', 'Failed to invoke delete operation');
          log.error('db', 'Failed to invoke patient delete', { error: error instanceof Error ? error.message : String(error) });
        } finally {
          setIsDeleting(false);
          setShowDeleteOptions(false);
        }
      },
    });
  };

  return (
    <section
      aria-label={`Patient record for ${patient.firstName} ${patient.lastName}`}
      className="bg-white rounded-3xl shadow-sm border border-slate-200/80 flex flex-col h-full overflow-hidden"
    >
      {/* Profile Header */}
      <div className="bg-slate-50/50 border-b border-slate-100 px-5 py-4 shrink-0 relative">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex gap-4 items-center">
            <div className="w-12 h-12 rounded-full bg-indigo-50 border-2 border-white shadow-xs flex items-center justify-center text-lg font-bold text-indigo-600 shrink-0" aria-hidden="true">
              {patient.firstName.charAt(0)}
            </div>

            <div>
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <h2 className="text-xl font-bold text-slate-800 tracking-tight">
                  {patient.firstName} {patient.lastName}
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-100">
                  {sortedInvoices.length} {sortedInvoices.length === 1 ? 'Invoice' : 'Invoices'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400">Gender:</span>
                  <span className="text-slate-800 capitalize">{patient.gender.toLowerCase()}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400">Age:</span>
                  <span className="text-slate-800">{patient.age} yrs</span>
                </div>
                {patient.phone && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-400">Phone:</span>
                    <span className="text-slate-800 font-medium">{patient.phone}</span>
                  </div>
                )}
                {patient.uhid && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-400">UHID:</span>
                    <span className="text-slate-800 font-mono">{patient.uhid}</span>
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400">Last visit:</span>
                  <span className="text-slate-800">{formatDateDDMMYYYY(latest.date)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Right side financial summary & actions */}
          <div className="flex flex-col items-end gap-3">
            <div className="flex items-center gap-5">
              <div className="text-right">
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">
                  Total Billed
                </div>
                <div className="text-lg font-bold text-slate-800">₹{totalBilled.toLocaleString()}</div>
              </div>

              <div className="text-right pl-4 border-l border-slate-200">
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">
                  {anyPartialInvoices ? 'Total Paid' : 'Total Value'}
                </div>
                <div className="text-xl font-bold text-emerald-600">₹{totalPaid.toLocaleString()}</div>
                {anyPartialInvoices && outstanding > 0 && (
                  <div className="text-[10px] font-bold text-amber-600 uppercase tracking-wider mt-0.5" title="Billed minus paid">
                    Due: ₹{outstanding.toLocaleString()}
                  </div>
                )}
              </div>
            </div>

            {/* Delete Dropdown */}
            <div className="relative" ref={deleteRef}>
              <button
                type="button"
                onClick={() => setShowDeleteOptions(!showDeleteOptions)}
                aria-expanded={showDeleteOptions}
                aria-haspopup="menu"
                className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-rose-50 hover:text-rose-600 rounded-lg transition-colors border border-slate-200 hover:border-rose-200 flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
                Delete Patient
              </button>
              {showDeleteOptions && (
                <div role="menu" aria-label="Delete patient options" className="absolute right-0 top-full mt-2 w-48 bg-white border border-slate-200 rounded-xl shadow-xl z-50 p-1 flex flex-col gap-1">
                  <div className="px-3 py-2 text-xs font-semibold text-slate-400 uppercase tracking-wider">Delete from:</div>
                  <button role="menuitem" type="button" disabled={isDeleting} onClick={() => handleDelete('local')} className="text-left px-3 py-2 text-sm text-slate-700 hover:bg-rose-50 hover:text-rose-600 rounded-lg transition-colors flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"><span>Local Only</span></button>
                  <button role="menuitem" type="button" disabled={isDeleting || !hasCloudData} onClick={() => handleDelete('cloud')} className={`text-left px-3 py-2 text-sm rounded-lg transition-colors flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${!hasCloudData ? 'text-slate-400 opacity-50 cursor-not-allowed bg-slate-50' : 'text-slate-700 hover:bg-rose-50 hover:text-rose-600'}`}><span>Cloud Only</span></button>
                  <div className="h-px bg-slate-100 my-1"></div>
                  <button role="menuitem" type="button" disabled={isDeleting || !hasCloudData} onClick={() => handleDelete('both')} className={`text-left px-3 py-2 text-sm font-semibold rounded-lg transition-colors flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${!hasCloudData ? 'text-rose-300 opacity-50 cursor-not-allowed bg-slate-50' : 'text-rose-600 hover:bg-rose-50'}`}><span>Everywhere</span></button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Section Header */}
      <div className="bg-white border-b border-slate-100 px-5 py-2.5 shrink-0">
        <div className="flex items-center justify-between gap-4">
          <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
            Invoice History ({sortedInvoices.length})
          </h3>
          {sortedInvoices.length > 1 ? (
            <button
              type="button"
              onClick={() => {
                const visible = sortedInvoices.slice(0, modalVisibleCount);
                const allExpanded = visible.every((inv, i) => expandedMap[inv.id ?? i] ?? i === 0);
                const next: Record<number, boolean> = {};
                visible.forEach((inv, i) => {
                  next[inv.id ?? i] = !allExpanded;
                });
                setExpandedMap(next);
              }}
              className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded px-1.5 py-0.5"
            >
              {sortedInvoices.slice(0, modalVisibleCount).every((inv, i) => expandedMap[inv.id ?? i] ?? i === 0)
                ? 'Collapse All'
                : 'Expand All'}
            </button>
          ) : (
            <span className="text-xs text-slate-400">Newest first</span>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="overflow-y-auto p-3 bg-slate-50/30 flex-1 custom-scrollbar">
        <div className="space-y-2.5">
          {sortedInvoices.slice(0, modalVisibleCount).map((invoice, idx) => {
            const key = invoice.id ?? idx;
            const expanded = expandedMap[key] ?? idx === 0;
            return (
              <InvoiceHistoryCard
                key={invoice.id ?? invoice.invoiceNumber}
                invoice={invoice}
                index={idx}
                totalCount={sortedInvoices.length}
                onPrint={onPrintInvoice}
                isExpanded={expanded}
                onToggleExpand={() => setExpandedMap(prev => ({ ...prev, [key]: !expanded }))}
              />
            );
          })}

          {modalVisibleCount < sortedInvoices.length && (
            <div className="flex justify-center pt-4 pb-2">
              <button
                type="button"
                onClick={() => setModalVisibleCount(prev => prev + 5)}
                className="px-6 py-2.5 bg-white text-slate-600 border border-slate-300 rounded-xl hover:bg-slate-50 font-semibold shadow-xs transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                Load More History (Showing {modalVisibleCount} of {sortedInvoices.length})
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
