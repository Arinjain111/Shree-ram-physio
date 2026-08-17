import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useUI } from '@/context/UIContext';
import { ipcRenderer } from '@/lib/ipc';
import type { TreatmentSessionSummary, TreatmentSession, PainTrendPoint } from '@/types/database.types';
import { SessionLogModal } from './SessionLogModal';
import { PainTrendChart } from './PainTrendChart';
import SessionContextMenu, { type ContextMenuItem } from './SessionContextMenu';

interface TreatmentSessionPanelProps {
  patientId: number;
  patientName?: string;
}

type SessionFilter = 'all' | 'today' | 'upcoming' | 'overdue' | 'attended' | 'cancelled' | 'noShow' | 'pending';

const FILTER_LABELS: Record<SessionFilter, string> = {
  all: 'All',
  today: 'Today',
  upcoming: 'Upcoming',
  overdue: 'Overdue',
  attended: 'Attended',
  cancelled: 'Cancelled',
  noShow: 'No-show',
  pending: 'Pending',
};

const todayStr = () => new Date().toISOString().split('T')[0];

/** Compute the effective status of a session given its flags. */
function sessionStatus(s: TreatmentSession): 'attended' | 'cancelled' | 'noShow' | 'holiday' | 'pending' {
  if (s.isHoliday === 1) return 'holiday';
  if (s.attended === 1) return 'attended';
  if (s.cancelled === 1) return 'cancelled';
  if ((s as any).noShow === 1) return 'noShow';
  return 'pending';
}

/** Check if a session matches a specific filter key independently. */
function matchesSessionFilter(s: TreatmentSession, f: SessionFilter): boolean {
  if (f === 'all') return true;
  const status = sessionStatus(s);
  if (f === 'attended') return status === 'attended';
  if (f === 'cancelled') return status === 'cancelled';
  if (f === 'noShow') return status === 'noShow';
  if (f === 'pending') return status === 'pending';
  const today = todayStr();
  if (f === 'today') return s.date === today;
  if (f === 'upcoming') return status === 'pending' && !!s.date && s.date >= today;
  if (f === 'overdue') return status === 'pending' && !!s.date && s.date < today;
  return true;
}

export const TreatmentSessionPanel = ({ patientId, patientName }: TreatmentSessionPanelProps) => {
  const { showToast, showModal } = useUI();
  const navigate = useNavigate();
  const [treatments, setTreatments] = useState<TreatmentSessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingSession, setEditingSession] = useState<{ session: TreatmentSession; treatmentName: string; minDate?: string | null; maxDate?: string | null } | null>(null);
  const [painTrend, setPainTrend] = useState<PainTrendPoint[]>([]);
  const [showTrendFor, setShowTrendFor] = useState<number | null>(null);
  const [showHolidayForm, setShowHolidayForm] = useState<number | null>(null);
  // Holiday form is now scoped per-treatment-id — opening it on treatment A
  // then flipping to treatment B no longer carries the date over silently
  // (was audit bug D19).
  const [holidayForms, setHolidayForms] = useState<Record<number, { date: string; type: 'holiday' | 'patient_leave' | 'doctor_leave'; notes: string }>>({});
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; session: TreatmentSession; treatmentName: string; minDate?: string | null; maxDate?: string | null } | null>(null);
  const [filter, setFilter] = useState<SessionFilter>('all');

  const loadData = useCallback(async () => {
    try {
      const result = await ipcRenderer.invoke('get-patient-sessions-summary', patientId);
      if (result.success) {
        setTreatments(result.treatments);
      }
    } catch (error) {
      showToast('error', 'Failed to load session data');
    } finally {
      setLoading(false);
    }
  }, [patientId, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const loadPainTrend = async (treatmentId: number) => {
    try {
      const result = await ipcRenderer.invoke('get-pain-trend', treatmentId);
      if (result.success) {
        setPainTrend(result.trend);
        setShowTrendFor(treatmentId);
      }
    } catch {
      showToast('error', 'Failed to load pain trend');
    }
  };


  const getHolidayForm = (treatmentId: number) => {
    if (!holidayForms[treatmentId]) {
      return { date: todayStr(), type: 'holiday' as const, notes: '' };
    }
    return holidayForms[treatmentId];
  };

  const updateHolidayForm = (treatmentId: number, patch: Partial<{ date: string; type: 'holiday' | 'patient_leave' | 'doctor_leave'; notes: string }>) => {
    setHolidayForms(prev => ({
      ...prev,
      [treatmentId]: { ...getHolidayForm(treatmentId), ...patch }
    }));
  };

  const handleAddHoliday = async (treatmentId: number) => {
    const form = getHolidayForm(treatmentId);
    try {
      const result = await ipcRenderer.invoke('add-holiday-leave', {
        treatmentId,
        date: form.date,
        type: form.type,
        notes: form.notes || undefined
      });
      if (result.success) {
        showToast('success', `${form.type.replace('_', ' ')} logged`);
        setShowHolidayForm(null);
        updateHolidayForm(treatmentId, { notes: '' });
        loadData();
      } else {
        showToast('error', result.error || 'Failed to add holiday');
      }
    } catch {
      showToast('error', 'Failed to add holiday');
    }
  };

  const handleQuickAttended = async (session: TreatmentSession) => {
    try {
      const result = await ipcRenderer.invoke('mark-session-attended', session.id, null, null);
      if (result.success) {
        showToast('success', `Session ${session.sessionNumber} marked attended`);
        loadData();
      } else {
        showToast('error', result.error || 'Failed to mark attended');
      }
    } catch {
      showToast('error', 'Failed to mark attended');
    }
  };

  const handleMarkNoShow = async (session: TreatmentSession) => {
    try {
      const result = await ipcRenderer.invoke('mark-session-no-show', session.id);
      if (result.success) {
        showToast('success', `Session ${session.sessionNumber} marked as no-show`);
        loadData();
      } else {
        showToast('error', result.error || 'Failed to mark no-show');
      }
    } catch {
      showToast('error', 'Failed to mark no-show');
    }
  };

  const handleBulkMarkToday = async (treatmentId: number) => {
    try {
      const result = await ipcRenderer.invoke('bulk-mark-today-attended', treatmentId);
      if (result.success) {
        showToast('success', result.count > 0
          ? `${result.count} session${result.count === 1 ? '' : 's'} marked attended`
          : 'No sessions scheduled for today');
        loadData();
      } else {
        showToast('error', result.error || 'Failed to bulk-mark sessions');
      }
    } catch {
      showToast('error', 'Failed to bulk-mark sessions');
    }
  };

  // Build a delete menu that supports local|cloud|both — mirrors the
  // invoice delete flow so the cloud copy doesn't silently reappear on
  // next sync (audit bug D11).
  const handleDeleteSession = (session: TreatmentSession) => {
    const isSynced = session.syncStatus === 'SYNCED' && !!session.cloudId;
    showModal({
      title: 'Delete Session',
      message: isSynced
        ? `Permanently delete session ${session.sessionNumber}? Choose where to delete.`
        : `Permanently delete session ${session.sessionNumber}? This cannot be undone.`,
      type: 'danger',
      confirmText: isSynced ? 'Delete everywhere' : 'Delete',
      cancelText: 'Cancel',
      onConfirm: async () => {
        try {
          const target: 'local' | 'cloud' | 'both' = isSynced ? 'both' : 'local';
          const result = await ipcRenderer.invoke('delete-treatment-session', session.id, target);
          if (result.success) {
            showToast('success', `Session ${session.sessionNumber} deleted`);
            loadData();
          } else {
            showToast('error', result.error || 'Failed to delete session');
          }
        } catch {
          showToast('error', 'Failed to delete session');
        }
      }
    });
  };

  const handleResetSession = (session: TreatmentSession) => {
    showModal({
      title: 'Reset Session',
      message: `Reset session ${session.sessionNumber} to pending? This will clear all logged data.`,
      type: 'warning',
      confirmText: 'Reset',
      cancelText: 'Cancel',
      onConfirm: async () => {
        try {
          const result = await ipcRenderer.invoke('reset-treatment-session', session.id);
          if (result.success) {
            showToast('success', `Session ${session.sessionNumber} reset`);
            loadData();
          } else {
            showToast('error', result.error || 'Failed to reset session');
          }
        } catch {
          showToast('error', 'Failed to reset session');
        }
      }
    });
  };

  const buildContextMenu = (session: TreatmentSession, treatmentName: string, opts?: { minDate?: string | null; maxDate?: string | null }): ContextMenuItem[] => {
    const status = sessionStatus(session);

    return [
      {
        label: 'Open full editor',
        icon: <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>,
        onClick: () => setEditingSession({ session, treatmentName, minDate: opts?.minDate, maxDate: opts?.maxDate }),
      },
      { label: '', onClick: () => {}, separator: true },
      {
        label: 'Mark as Attended (quick)',
        icon: <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>,
        onClick: () => handleQuickAttended(session),
        disabled: status === 'attended' || status === 'holiday',
      },
      {
        label: 'Mark as No-show',
        icon: <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
        onClick: () => handleMarkNoShow(session),
        disabled: status === 'noShow' || status === 'attended' || status === 'cancelled' || status === 'holiday',
      },
      { label: '', onClick: () => {}, separator: true },
      {
        label: 'Reset to Pending',
        icon: <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>,
        onClick: () => handleResetSession(session),
        disabled: status === 'pending',
      },
      {
        label: 'Delete Session',
        icon: <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>,
        onClick: () => handleDeleteSession(session),
        destructive: true,
      },
    ];
  };

  // === Sort treatments "active-first" ===
  // A treatment is "active" if it has any pending / no-show / overdue sessions.
  // Inactive treatments (fully completed or fully cancelled) sink to the bottom.
  const sortedTreatments = useMemo(() => {
    const today = todayStr();
    const score = (t: TreatmentSessionSummary) => {
      const hasPending = t.pendingCount > 0;
      const hasOverdue = t.sessions.some(s =>
        sessionStatus(s) === 'pending' && s.date && s.date < today
      );
      if (hasOverdue) return 0; // most urgent
      if (hasPending) return 1;
      return 2; // historical
    };
    return [...treatments].sort((a, b) => {
      const sa = score(a), sb = score(b);
      if (sa !== sb) return sa - sb;
      // within the same bucket, newest invoice first
      return b.invoiceNumber.localeCompare(a.invoiceNumber);
    });
  }, [treatments]);

  const filterFn = useCallback((s: TreatmentSession): boolean => {
    return matchesSessionFilter(s, filter);
  }, [filter]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-6 h-6 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (treatments.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-center">
        <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center mb-4">
          <svg className="w-8 h-8 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
          </svg>
        </div>
        <h3 className="text-lg font-bold text-slate-700 mb-1">No Session Data</h3>
        <p className="text-sm text-slate-500 max-w-sm">
          Sessions are tracked per treatment. When this patient has treatments with sessions, they'll appear here.
        </p>
      </div>
    );
  }

  const totalAttended = treatments.reduce((s, t) => s + t.attendedCount, 0);
  const totalSessions = treatments.reduce((s, t) => s + t.totalSessions, 0);
  const totalPending = treatments.reduce((s, t) => s + t.pendingCount, 0);
  const totalCancelled = treatments.reduce((s, t) => s + t.cancelledCount, 0);
  const totalNoShow = treatments.reduce((s, t) => s + (t.noShowCount ?? 0), 0);
  const totalHoliday = treatments.reduce((s, t) => s + (t.holidayCount ?? 0), 0);
  const attendanceRate = (totalAttended + totalNoShow) > 0
    ? Math.round((totalAttended / (totalAttended + totalNoShow)) * 100)
    : 0;
  const completionPct = totalSessions > 0 ? Math.round((totalAttended / totalSessions) * 100) : 0;
  const today = todayStr();
  const dueTodayCount = treatments.reduce(
    (s, t) => s + t.sessions.filter(x => x.date === today && sessionStatus(x) === 'pending').length,
    0
  );

  return (
    <div className="space-y-6">
      {/* Treatment Journey Header */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-xl bg-indigo-50 border border-indigo-100 flex flex-col items-center justify-center text-indigo-600 font-bold">
              <span className="text-sm leading-tight font-extrabold">{totalAttended}</span>
              <span className="text-[10px] leading-tight text-slate-400 font-medium">/{totalSessions}</span>
            </div>
            <div>
              <div className="text-base font-bold text-slate-800 flex items-center gap-2">
                Treatment Journey
                <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-100">
                  {completionPct}% Complete
                </span>
              </div>
              <p className="text-xs text-slate-500 font-medium">
                {totalPending} session{totalPending === 1 ? '' : 's'} remaining across {treatments.length} treatment plan{treatments.length === 1 ? '' : 's'}
              </p>
            </div>
          </div>

          {/* Compact Clinical Status Badges */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-50 border border-emerald-200/60 text-xs font-semibold text-emerald-700">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              {totalAttended} Attended {attendanceRate > 0 && `(${attendanceRate}%)`}
            </span>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-amber-50 border border-amber-200/60 text-xs font-semibold text-amber-700">
              <span className="w-2 h-2 rounded-full bg-amber-500" />
              {totalPending} Pending
            </span>
            {totalNoShow > 0 && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-orange-50 border border-orange-200/60 text-xs font-semibold text-orange-700">
                <span className="w-2 h-2 rounded-full bg-orange-500" />
                {totalNoShow} No-show
              </span>
            )}
            {totalCancelled > 0 && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-rose-50 border border-rose-200/60 text-xs font-semibold text-rose-700">
                <span className="w-2 h-2 rounded-full bg-rose-500" />
                {totalCancelled} Cancelled
              </span>
            )}
            {totalHoliday > 0 && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-purple-50 border border-purple-200/60 text-xs font-semibold text-purple-700">
                <span className="w-2 h-2 rounded-full bg-purple-500" />
                {totalHoliday} Leave / Holiday
              </span>
            )}
          </div>
        </div>

        {/* Overall progress bar */}
        <div className="pt-3">
          <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-2 rounded-full bg-indigo-600 transition-all duration-500"
              style={{ width: `${completionPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Banner: due today */}
      {dueTodayCount > 0 && (
        <div className="bg-linear-to-r from-indigo-50 to-purple-50 border border-indigo-100 rounded-2xl p-4 flex items-center justify-between gap-4">
          <div>
            <div className="text-xs font-bold text-indigo-700 uppercase tracking-wider mb-0.5">Due today</div>
            <div className="text-sm font-medium text-slate-700">
              {dueTodayCount} session{dueTodayCount === 1 ? '' : 's'} scheduled for today across this patient's treatments.
            </div>
          </div>
          <button
            onClick={() => setFilter(filter === 'today' ? 'all' : 'today')}
            className="px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-500 transition-colors whitespace-nowrap"
          >
            {filter === 'today' ? 'Showing today' : 'Show today only'}
          </button>
        </div>
      )}

      {/* Filter strip */}
      <div className="flex flex-wrap gap-1.5">
        {(Object.keys(FILTER_LABELS) as SessionFilter[]).map(f => {
          const count = treatments.reduce(
            (s, t) => s + t.sessions.filter(session => matchesSessionFilter(session, f)).length,
            0
          );
          if (f !== 'all' && count === 0 && filter !== f) return null;
          const isActive = filter === f;
          return (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-xl border transition-all flex items-center gap-1.5 ${
                isActive
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs shadow-indigo-200'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:bg-slate-50'
              }`}
            >
              <span>{FILTER_LABELS[f]}</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                isActive ? 'bg-indigo-700/90 text-white' : 'bg-slate-100 text-slate-600'
              }`}>
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Per-treatment panels */}
      {sortedTreatments.map(treatment => {
        const pct = treatment.totalSessions > 0
          ? Math.round((treatment.attendedCount / treatment.totalSessions) * 100)
          : 0;
        const filteredSessions = treatment.sessions.filter(filterFn);
        const hasTodaysSession = treatment.sessions.some(
          s => s.date === today && sessionStatus(s) === 'pending'
        );
        const exhausted = treatment.sessions.length > 0
          && treatment.pendingCount === 0
          && treatment.sessions.every(s => sessionStatus(s) !== 'pending');

        return (
          <div key={treatment.treatmentId} className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
            {/* Treatment header */}
            <div className="px-6 py-4 bg-slate-50/70 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <h4 className="text-base font-bold text-slate-900">{treatment.treatmentName}</h4>
                  <span className="text-xs font-bold text-slate-500 bg-white px-2 py-0.5 rounded-md border border-slate-200 shadow-2xs">
                    INV #{treatment.invoiceNumber}
                  </span>
                  {treatment.startDate && treatment.endDate && (
                    <span className="text-xs text-slate-400 font-medium ml-1">
                      ({treatment.startDate} to {treatment.endDate})
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 text-xs font-medium text-slate-500">
                  <span className="text-emerald-600 font-semibold">{treatment.attendedCount} done</span>
                  <span className="w-1 h-1 rounded-full bg-slate-300" />
                  <span className="text-amber-600 font-semibold">{treatment.pendingCount} pending</span>
                  {treatment.noShowCount > 0 && (
                    <>
                      <span className="w-1 h-1 rounded-full bg-slate-300" />
                      <span className="text-orange-600 font-semibold">{treatment.noShowCount} no-show</span>
                    </>
                  )}
                  {treatment.cancelledCount > 0 && (
                    <>
                      <span className="w-1 h-1 rounded-full bg-slate-300" />
                      <span className="text-rose-600 font-semibold">{treatment.cancelledCount} cancelled</span>
                    </>
                  )}
                  <span className="w-1 h-1 rounded-full bg-slate-300" />
                  <span className="text-indigo-600 font-bold">{pct}% completed</span>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {hasTodaysSession && (
                  <button
                    onClick={() => handleBulkMarkToday(treatment.treatmentId)}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-xl shadow-2xs transition-all flex items-center gap-1.5"
                    title="Mark all of today's sessions as attended"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" /></svg>
                    Mark today attended
                  </button>
                )}
                {exhausted && (
                  <button
                    onClick={() => navigate(`/invoice-generator?patientId=${patientId}&patientName=${encodeURIComponent(patientName || '')}`)}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-purple-600 hover:bg-purple-500 rounded-xl shadow-2xs transition-all flex items-center gap-1.5"
                    title="All sessions finalized — create a new invoice to continue this patient's treatment"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" /></svg>
                    Book next treatment
                  </button>
                )}
                <button
                  onClick={() => loadPainTrend(treatment.treatmentId)}
                  className="px-3.5 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/80 rounded-xl hover:bg-indigo-100 transition-colors flex items-center gap-1.5"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" /></svg>
                  Pain Trend
                </button>
                <button
                  onClick={() => {
                    setShowHolidayForm(showHolidayForm === treatment.treatmentId ? null : treatment.treatmentId);
                    setShowTrendFor(null);
                  }}
                  className="px-3.5 py-1.5 text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200/80 rounded-xl hover:bg-amber-100 transition-colors flex items-center gap-1.5"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                  Holiday / Leave
                </button>
              </div>
            </div>

            {/* Treatment progress bar */}
            <div className="px-6 pt-3">
              <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                <div
                  className="h-1.5 rounded-full bg-indigo-600 transition-all duration-500"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>

            {/* Pain trend chart */}
            {showTrendFor === treatment.treatmentId && painTrend.length > 0 && (
              <div className="px-6 pt-4">
                <div className="bg-slate-50/50 rounded-2xl border border-slate-100 p-4">
                  <PainTrendChart trend={painTrend} />
                </div>
              </div>
            )}

            {/* Holiday form */}
            {showHolidayForm === treatment.treatmentId && (
              <div className="px-6 pt-4">
                <div className="bg-amber-50/50 rounded-2xl border border-amber-100 p-4 space-y-3">
                  <h5 className="text-xs font-bold text-amber-700 uppercase tracking-wider">Log Holiday / Leave</h5>
                  <div className="flex gap-3 items-end flex-wrap">
                    <div className="flex-1 min-w-35">
                      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1 block">Date</label>
                      <input
                        type="date"
                        value={getHolidayForm(treatment.treatmentId).date}
                        onChange={e => updateHolidayForm(treatment.treatmentId, { date: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-indigo-400 transition-all"
                      />
                    </div>
                    <div className="flex-1 min-w-35">
                      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1 block">Type</label>
                      <select
                        value={getHolidayForm(treatment.treatmentId).type}
                        onChange={e => updateHolidayForm(treatment.treatmentId, { type: e.target.value as any })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-indigo-400 transition-all"
                      >
                        <option value="holiday">Holiday</option>
                        <option value="patient_leave">Patient Leave</option>
                        <option value="doctor_leave">Doctor Leave</option>
                      </select>
                    </div>
                    <div className="flex-2 min-w-40">
                      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1 block">Notes</label>
                      <input
                        type="text"
                        value={getHolidayForm(treatment.treatmentId).notes}
                        onChange={e => updateHolidayForm(treatment.treatmentId, { notes: e.target.value })}
                        placeholder="Optional note..."
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-indigo-400 transition-all"
                      />
                    </div>
                    <button
                      onClick={() => handleAddHoliday(treatment.treatmentId)}
                      className="px-4 py-2 text-sm font-semibold text-white bg-amber-600 rounded-xl hover:bg-amber-500 transition-all shadow-sm whitespace-nowrap"
                    >
                      Add
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Sessions timeline grid */}
            <div className="p-6">
              {filteredSessions.length === 0 ? (
                <p className="text-sm text-slate-400 py-4 text-center">
                  No sessions match the current filter.
                </p>
              ) : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(115px,1fr))] gap-2.5">
                  {filteredSessions.map(session => {
                    const status = sessionStatus(session);
                    const isQuickAttended = status === 'attended' && session.painBefore === null && session.painAfter === null;

                    let ringColor = 'border-slate-200 bg-white hover:border-slate-300 text-slate-700';
                    let badgeBg = 'bg-slate-100 text-slate-600';
                    let statusText = 'Pending';

                    if (status === 'attended') {
                      ringColor = 'border-emerald-200 bg-emerald-50/50 hover:border-emerald-300 text-emerald-900';
                      badgeBg = 'bg-emerald-100 text-emerald-800';
                      statusText = 'Attended';
                    } else if (status === 'noShow') {
                      ringColor = 'border-orange-200 bg-orange-50/50 hover:border-orange-300 text-orange-900';
                      badgeBg = 'bg-orange-100 text-orange-800';
                      statusText = 'No-show';
                    } else if (status === 'cancelled') {
                      ringColor = 'border-rose-200 bg-rose-50/50 hover:border-rose-300 text-rose-900';
                      badgeBg = 'bg-rose-100 text-rose-800';
                      statusText = 'Cancelled';
                    } else if (status === 'holiday') {
                      ringColor = 'border-purple-200 bg-purple-50/50 hover:border-purple-300 text-purple-900';
                      badgeBg = 'bg-purple-100 text-purple-800';
                      statusText = 'Holiday';
                    }

                    const formattedDate = session.date
                      ? new Date(session.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
                      : 'No date';

                    return (
                      <button
                        key={session.id}
                        onClick={() => setEditingSession({ session, treatmentName: treatment.treatmentName, minDate: treatment.startDate, maxDate: treatment.endDate })}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setContextMenu({ x: e.clientX, y: e.clientY, session, treatmentName: treatment.treatmentName, minDate: treatment.startDate, maxDate: treatment.endDate });
                        }}
                        className={`group relative p-2.5 rounded-xl border text-left flex flex-col justify-between transition-all duration-150 hover:shadow-md cursor-pointer ${ringColor}`}
                        title={`Session ${session.sessionNumber} (${statusText})\nDate: ${session.date || 'Unscheduled'}\n\nClick: Edit Log • Right-click: Actions`}
                      >
                        {/* Top: Session # and Status Pill */}
                        <div className="flex items-center justify-between gap-1 mb-1.5">
                          <span className="text-xs font-black tracking-tight">
                            {status === 'holiday' ? 'LEAVE' : `S${session.sessionNumber}`}
                          </span>
                          <span className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${badgeBg}`}>
                            {status === 'holiday' ? 'Holiday' : statusText}
                          </span>
                        </div>

                        {/* Middle: Date */}
                        <div className="text-[11px] font-medium text-slate-500 mb-1">
                          {formattedDate}
                        </div>

                        {/* Bottom: Pain change delta or note */}
                        {status === 'attended' && session.painBefore !== null ? (
                          <div className="text-[10px] font-bold text-emerald-700 bg-emerald-100/70 px-1.5 py-0.5 rounded flex items-center justify-between">
                            <span>Pain</span>
                            <span>{session.painBefore} → {session.painAfter}</span>
                          </div>
                        ) : isQuickAttended ? (
                          <div className="text-[9px] font-semibold text-slate-400 italic">
                            Quick logged
                          </div>
                        ) : status === 'holiday' && session.notes ? (
                          <div className="text-[9px] font-semibold text-purple-700 truncate" title={session.notes}>
                            {session.notes.replace(/^\[.*?\]\s*/, '') || 'Clinic closure'}
                          </div>
                        ) : (
                          <div className="text-[9px] font-medium text-slate-400">
                            Click to log
                          </div>
                        )}

                        {/* Sync badge indicator */}
                        {session.syncStatus && session.syncStatus !== 'SYNCED' && (
                          <span
                            className={`absolute -top-1 -right-1 w-2 h-2 rounded-full border border-white ${
                              session.syncStatus === 'PENDING' ? 'bg-amber-400' :
                              session.syncStatus === 'CONFLICT' ? 'bg-rose-500' : 'bg-slate-400'
                            }`}
                            title={`Sync: ${session.syncStatus}`}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })}

      {/* Session log modal */}
      {editingSession && (
        <SessionLogModal
          session={editingSession.session}
          treatmentName={editingSession.treatmentName}
          minDate={editingSession.minDate}
          maxDate={editingSession.maxDate}
          onClose={() => setEditingSession(null)}
          onSaved={loadData}
        />
      )}

      {/* Context menu */}
      {contextMenu && (
        <SessionContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={buildContextMenu(contextMenu.session, contextMenu.treatmentName, { minDate: contextMenu.minDate, maxDate: contextMenu.maxDate })}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
};
