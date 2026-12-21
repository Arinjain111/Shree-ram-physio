import { useState, useEffect, useRef } from 'react';
import type { DatabaseInvoice } from '@/types/database.types';
import TreatmentCalendar, { COLORS } from './TreatmentCalendar';
import { useNavigate } from 'react-router-dom';
import { useUI } from '@/context/UIContext';
import { useLogger } from '@/utils/logger';
import { ipcRenderer } from '@/lib/ipc';
import { formatDateDDMMYYYY } from '@/utils/dateUtils';

// Icons
const EditIcon = () => <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.586-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.414-8.414z" /></svg>;
const CopyIcon = () => <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h8m-8 4h8m-8 4h5M7 21h10a2 2 0 002-2V7.414a2 2 0 00-.586-1.414l-2.414-2.414A2 2 0 0014.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>;
const PrintIcon = () => <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" /></svg>;
const DeleteIcon = () => <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>;

const getSyncStatusBadge = (status?: string) => {
  if (!status) return null;
  const isSynced = status === 'SYNCED';
  const isConflict = status === 'CONFLICT';
  const colorClass = isSynced ? 'bg-emerald-500' : isConflict ? 'bg-rose-500' : 'bg-amber-500';
  return (
    <div className="flex items-center gap-1.5 px-2 py-0.5 bg-white border border-slate-200 rounded-lg shadow-xs" title={`Sync status: ${status}`}>
      <span className={`w-2 h-2 rounded-full ${colorClass}`} aria-hidden="true"></span>
      <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider">{isSynced ? 'Synced' : isConflict ? 'Conflict' : 'Pending'}</span>
    </div>
  );
};

const getPaymentStatusBadge = (status?: string, total = 0, amountPaid = 0) => {
  const normalized = (status || 'unpaid').toLowerCase();
  const due = Math.max(0, total - amountPaid);

  if (normalized === 'paid') {
    return (
      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200">
        Paid
      </span>
    );
  }
  if (normalized === 'partial') {
    return (
      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-amber-50 text-amber-700 border border-amber-200" title={`Paid ₹${amountPaid.toLocaleString()} · Due ₹${due.toLocaleString()}`}>
        Partial (Due ₹{due.toLocaleString()})
      </span>
    );
  }
  if (normalized === 'overdue') {
    return (
      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-rose-50 text-rose-700 border border-rose-200">
        Overdue
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-rose-50 text-rose-700 border border-rose-200">
      Unpaid
    </span>
  );
};

interface InvoiceHistoryCardProps {
  invoice: DatabaseInvoice;
  index: number;
  totalCount: number;
  onPrint: (invoice: DatabaseInvoice) => void;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
}

export const InvoiceHistoryCard = ({ invoice, index, totalCount, onPrint, isExpanded: controlledExpanded, onToggleExpand }: InvoiceHistoryCardProps) => {
  const navigate = useNavigate();
  const { showModal, showToast } = useUI();
  const canEdit = invoice.syncStatus !== 'SYNCED';
  const hasCloudData = !!invoice.cloudId;
  const [showDeleteOptions, setShowDeleteOptions] = useState(false);
  const [internalExpanded, setInternalExpanded] = useState(index === 0);
  const isExpanded = controlledExpanded ?? internalExpanded;
  const toggleExpanded = onToggleExpand ?? (() => setInternalExpanded(prev => !prev));
  const deleteRef = useRef<HTMLDivElement>(null);
  const log = useLogger();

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

  const handleDelete = async (target: 'local' | 'cloud' | 'both') => {
    showModal({
      type: 'danger',
      title: `Delete Invoice (${target === 'both' ? 'Everywhere' : target})`,
      message: `Are you sure you want to delete this invoice ${target === 'both' ? 'everywhere' : 'from ' + target}?\nThis cannot be undone.`,
      confirmText: 'Yes, Delete',
      cancelText: 'Cancel',
      onConfirm: async () => {
        try {
          const result = await ipcRenderer.invoke('delete-invoice', invoice.id, target);
          if (result.success) {
            showToast('success', `Invoice deleted successfully (${target})`);
            window.dispatchEvent(new CustomEvent('invoices-updated'));
          } else {
            showModal({
              title: 'Delete Failed',
              message: result.error || 'Unknown error occurred',
              type: 'danger',
              confirmText: 'Close',
            });
            if (result.errors?.length) {
              log.error('db', 'Invoice delete partial errors', { errors: result.errors });
            }
          }
        } catch (error) {
          showToast('error', 'Failed to invoke delete operation');
          log.error('db', 'Failed to invoke invoice delete', { error: error instanceof Error ? error.message : String(error) });
        } finally {
          setShowDeleteOptions(false);
        }
      },
    });
  };

  const totalAmount = Number(invoice.total) || 0;
  const amountPaid = Number(invoice.amountPaid ?? 0) || 0;
  const discountVal = Number(invoice.discount ?? 0) || 0;
  const totalSessions = invoice.treatments.reduce((sum, t) => sum + (Number(t.sessions) || 0), 0);

  return (
    <article
      aria-label={`Invoice ${invoice.invoiceNumber}`}
      className="bg-white rounded-2xl shadow-xs border border-slate-200/80 overflow-hidden"
    >
      {/* Invoice Header (click chevron or title area to collapse/expand) */}
      <div className={`px-4 py-3 bg-slate-50/60 flex flex-wrap justify-between items-center gap-3 ${isExpanded ? 'border-b border-slate-100' : ''}`}>
        <div
          role="button"
          tabIndex={0}
          onClick={toggleExpanded}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggleExpanded();
            }
          }}
          aria-expanded={isExpanded}
          aria-label={`${isExpanded ? 'Collapse' : 'Expand'} invoice ${invoice.invoiceNumber}`}
          className="flex items-center gap-3 cursor-pointer flex-1 min-w-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          <div className="w-8 h-8 rounded-full bg-white border border-slate-200 flex items-center justify-center font-bold text-slate-600 text-xs shadow-2xs shrink-0">
            #{totalCount - index}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5 mb-0.5">
              <p className="text-base font-bold text-slate-900 tracking-tight">INV #{invoice.invoiceNumber}</p>
              {getSyncStatusBadge(invoice.syncStatus)}
              {getPaymentStatusBadge(invoice.paymentStatus, totalAmount, amountPaid)}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 font-medium mt-1">
              <span>{formatDateDDMMYYYY(invoice.date)}</span>

              <span className="w-1 h-1 rounded-full bg-slate-300" aria-hidden="true"></span>
              <span className="px-2 py-0.5 rounded-md bg-slate-100 font-bold text-slate-700 border border-slate-200 shadow-xs uppercase tracking-wider text-[10px]">
                {invoice.paymentMethod || 'Cash'}
              </span>

              {!isExpanded && (
                <>
                  <span className="w-1 h-1 rounded-full bg-slate-300" aria-hidden="true"></span>
                  <span className="text-slate-500">{invoice.treatments.length} {invoice.treatments.length === 1 ? 'treatment' : 'treatments'} · {totalSessions} sessions</span>
                </>
              )}

              {invoice.TransactionId && (
                <>
                  <span className="w-1 h-1 rounded-full bg-slate-300" aria-hidden="true"></span>
                  <span>TX: <span className="font-bold text-slate-700 font-mono">{invoice.TransactionId}</span></span>
                </>
              )}

              {discountVal > 0 && (
                <>
                  <span className="w-1 h-1 rounded-full bg-slate-300" aria-hidden="true"></span>
                  <span className="text-indigo-700 font-semibold">
                    Discount: {invoice.discountType === 'percentage' ? `${discountVal}%` : `₹${discountVal.toLocaleString()}`}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Amount + Actions Row */}
        <div className="flex items-center gap-4 ml-auto">
          <div className="text-right pr-3 border-r border-slate-200">
            <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Amount</div>
            <div className="text-lg font-bold text-slate-900">₹{totalAmount.toLocaleString()}</div>
          </div>

          <div className="flex items-center gap-1">
            {canEdit ? (
              <button
                type="button"
                onClick={() => navigate('/invoice-generator', { state: { mode: 'edit', invoiceId: invoice.id } })}
                disabled={!invoice.id}
                className="p-2 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                title={!invoice.id ? 'Missing invoice id' : 'Edit this invoice (not synced yet)'}
                aria-label={!invoice.id ? 'Missing invoice id' : `Edit invoice ${invoice.invoiceNumber}`}
              >
                <EditIcon />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigate('/invoice-generator', { state: { mode: 'duplicate', invoiceId: invoice.id } })}
                disabled={!invoice.id}
                className="p-2 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                title={!invoice.id ? 'Missing invoice id' : 'Reissue: creates a new invoice based on this one'}
                aria-label={!invoice.id ? 'Missing invoice id' : `Reissue invoice ${invoice.invoiceNumber}`}
              >
                <CopyIcon />
              </button>
            )}

            <button
              type="button"
              onClick={() => onPrint(invoice)}
              className="p-2 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              title="Print Invoice"
              aria-label={`Print invoice ${invoice.invoiceNumber}`}
            >
              <PrintIcon />
            </button>

            <div className="relative" ref={deleteRef}>
              <button
                type="button"
                onClick={() => setShowDeleteOptions(!showDeleteOptions)}
                aria-expanded={showDeleteOptions}
                aria-haspopup="menu"
                className="p-2 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                title="Delete Invoice"
                aria-label={`Delete invoice ${invoice.invoiceNumber}`}
              >
                <DeleteIcon />
              </button>
              {showDeleteOptions && (
                <div role="menu" aria-label="Delete invoice options" className="absolute right-0 top-full mt-2 w-48 bg-white rounded-xl shadow-xl border border-slate-100 py-2 z-50 overflow-hidden">
                  <div className="px-3 py-2 text-xs font-semibold text-slate-400 uppercase tracking-wider">Delete from:</div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleDelete('local')}
                    className="w-full text-left px-4 py-2.5 text-sm text-slate-700 hover:bg-rose-50 hover:text-rose-600 transition-colors flex items-center justify-between group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                  >
                    <span>Local Database</span>
                    <span className="opacity-0 group-hover:opacity-100 text-rose-400" aria-hidden="true">→</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleDelete('cloud')}
                    disabled={!hasCloudData}
                    className={`w-full text-left px-4 py-2.5 text-sm transition-colors flex items-center justify-between group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${!hasCloudData ? 'text-slate-400 opacity-50 cursor-not-allowed bg-slate-50' : 'text-slate-700 hover:bg-rose-50 hover:text-rose-600'}`}
                  >
                    <span>Cloud Database</span>
                    {hasCloudData && <span className="opacity-0 group-hover:opacity-100 text-rose-400" aria-hidden="true">→</span>}
                  </button>
                  <div className="h-px bg-slate-100 my-1"></div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleDelete('both')}
                    disabled={!hasCloudData}
                    className={`w-full text-left px-4 py-2.5 text-sm font-medium transition-colors flex items-center justify-between group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${!hasCloudData ? 'text-rose-300 opacity-50 cursor-not-allowed bg-slate-50' : 'text-rose-600 hover:bg-rose-50'}`}
                  >
                    <span>Everywhere</span>
                    {hasCloudData && <span className="opacity-0 group-hover:opacity-100" aria-hidden="true">→</span>}
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={toggleExpanded}
              aria-expanded={isExpanded}
              aria-label={isExpanded ? `Collapse invoice ${invoice.invoiceNumber}` : `Expand invoice ${invoice.invoiceNumber}`}
              title={isExpanded ? 'Collapse details' : 'Expand details'}
              className="p-2 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <svg className={`w-4 h-4 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {isExpanded && (
      <div className="p-4 grid lg:grid-cols-12 gap-5 items-start">
        {/* Left Column: Diagnosis, Notes & Treatments */}
        <div className="lg:col-span-5 space-y-3">
          {invoice.diagnosis && (
            <div>
              <h4 className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">Diagnosis</h4>
              <p className="text-slate-800 text-xs sm:text-sm font-medium leading-relaxed bg-amber-50/60 px-3 py-2 rounded-xl border border-amber-100/80">{invoice.diagnosis}</p>
            </div>
          )}

          {invoice.notes && (
            <div>
              <h4 className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">Notes</h4>
              <p className="text-slate-700 text-xs sm:text-sm leading-relaxed bg-slate-50/70 px-3 py-2 rounded-xl border border-slate-200/70">{invoice.notes}</p>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <h4 className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                Treatments ({invoice.treatments.length})
              </h4>
              <span className="text-[11px] font-medium text-slate-500">{totalSessions} total sessions</span>
            </div>
            <div className="flex flex-col gap-1.5">
              {invoice.treatments.map((t, idx) => {
                const color = COLORS[idx % COLORS.length];
                return (
                  <div key={idx} className="flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl border border-slate-200/70 bg-white">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <div className={`w-2 h-2 rounded-full shrink-0 ${color.dot}`} aria-hidden="true" />
                        <span className="text-xs sm:text-sm font-semibold text-slate-800 truncate">{t.name}</span>
                      </div>
                      <div className="text-[11px] font-medium text-slate-500 pl-4 mt-0.5">
                        {t.sessions} {t.sessions === 1 ? 'session' : 'sessions'} &bull; {formatDateDDMMYYYY(t.startDate)} – {formatDateDDMMYYYY(t.endDate)}
                      </div>
                    </div>
                    <div className="text-xs sm:text-sm font-bold text-slate-700 shrink-0 tabular-nums">
                      ₹{(Number(t.amount) || 0).toLocaleString()}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Column: Treatment Calendar */}
        <div className="lg:col-span-7">
          <h4 className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Treatment Schedule</h4>
          <TreatmentCalendar treatments={invoice.treatments} />
        </div>
      </div>
      )}
    </article>
  );
};
