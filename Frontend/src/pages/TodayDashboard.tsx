import { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { ipcRenderer } from '@/lib/ipc';
import { useUI } from '@/context/UIContext';
import PageHeader from '@/components/layout/PageHeader';
import { 
  CalendarDaysIcon, 
  ChevronLeftIcon, 
  ChevronRightIcon, 
  MagnifyingGlassIcon,
  ArrowsPointingOutIcon,
  XMarkIcon,
  UserIcon,
  CheckIcon,
  SparklesIcon,
  ArrowPathIcon
} from '@heroicons/react/24/outline';
import { SessionLogModal } from '@/components/database/SessionLogModal';
import type { TreatmentSession } from '@/types/database.types';

interface DashboardSession {
  id: number;
  sessionNumber: number;
  date: string | null;
  attended: number;
  cancelled: number;
  noShow: number;
  isHoliday: number;
  painBefore: number | null;
  painAfter: number | null;
  notes: string;
  progress: string | null;
  syncStatus?: string;
  cloudId?: number | null;
  treatmentId?: number;
  treatmentName?: string;
  totalSessions?: number;
  invoiceNumber?: string;
  patientId?: number;
  patientName?: string | null;
  patientUhid?: string | null;
  patientPhone?: string | null;
  patientGender?: string | null;
  patientAge?: number | null;
}

interface CalendarMonthSession {
  id: number;
  date: string | null;
  attended: number;
  cancelled: number;
  noShow: number;
  isHoliday: number;
  treatmentName?: string;
  patientName?: string | null;
  sessionNumber: number;
  totalSessions?: number;
  invoiceNumber?: string;
  patientId?: number;
}

interface SessionStats {
  today: number;
  overdue: number;
  upcoming: number;
  noShow: number;
  attended: number;
  total: number;
  completionRate: number;
  noShowRate: number;
}

type TabKey = 'today' | 'upcoming' | 'overdue' | 'custom';
type CalendarViewMode = 'month' | 'week';

const WEEKDAY_LABELS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_LABELS_FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function startOfWeek(d: Date): Date {
  const r = new Date(d);
  const day = (r.getDay() + 6) % 7;
  r.setDate(r.getDate() - day);
  r.setHours(0, 0, 0, 0);
  return r;
}

function startOfMonth(d: Date): Date {
  const r = new Date(d.getFullYear(), d.getMonth(), 1);
  r.setHours(0, 0, 0, 0);
  return r;
}

function addDays(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

function sessionStatusBadge(s: { attended: number; isHoliday: number; cancelled: number; noShow: number }) {
  if (s.attended === 1) return { label: 'Attended', cls: 'bg-emerald-100 text-emerald-800 border border-emerald-200' };
  if (s.isHoliday === 1) return { label: 'Holiday', cls: 'bg-purple-100 text-purple-800 border border-purple-200' };
  if (s.cancelled === 1) return { label: 'Cancelled', cls: 'bg-rose-100 text-rose-800 border border-rose-200' };
  if (s.noShow === 1) return { label: 'No-show', cls: 'bg-orange-100 text-orange-800 border border-orange-200' };
  return { label: 'Pending', cls: 'bg-amber-100 text-amber-800 border border-amber-200' };
}

export default function TodayDashboard() {
  const { showToast } = useUI();
  const navigate = useNavigate();
  const today = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);
  const todayDateStr = useMemo(() => ymd(today), [today]);

  const [stats, setStats] = useState<SessionStats | null>(null);
  const [tab, setTab] = useState<TabKey>('today');
  const [sessions, setSessions] = useState<DashboardSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Mini Calendar & Enlarged Calendar States
  const [calendarCursor, setCalendarCursor] = useState<Date>(startOfMonth(today));
  const [weekCursor, setWeekCursor] = useState<Date>(startOfWeek(today));
  const [monthSessions, setMonthSessions] = useState<CalendarMonthSession[]>([]);
  const [selectedCustomDate, setSelectedCustomDate] = useState<string | null>(null);
  const [isCalendarExpanded, setIsCalendarExpanded] = useState(false);
  const [expandedViewMode, setExpandedViewMode] = useState<CalendarViewMode>('month');

  // Quick edit modal
  const [editingSession, setEditingSession] = useState<{
    session: TreatmentSession;
    treatmentName: string;
  } | null>(null);

  // Month grid dates for mini-calendar (42 cells: 6 weeks × 7 days)
  const { monthGridStart, monthGridEnd, miniCalendarDays } = useMemo(() => {
    const firstDay = startOfMonth(calendarCursor);
    const gridStart = startOfWeek(firstDay);
    const daysArr: Date[] = [];
    for (let i = 0; i < 42; i++) {
      daysArr.push(addDays(gridStart, i));
    }
    const gridEnd = addDays(gridStart, 41);
    return { monthGridStart: gridStart, monthGridEnd: gridEnd, miniCalendarDays: daysArr };
  }, [calendarCursor]);

  // Week days for week view mode
  const weekDays = useMemo(() => {
    const start = startOfWeek(weekCursor);
    const arr: Date[] = [];
    for (let i = 0; i < 7; i++) {
      arr.push(addDays(start, i));
    }
    return arr;
  }, [weekCursor]);

  // Load overall clinic session stats
  const loadStats = useCallback(async () => {
    try {
      const r = await ipcRenderer.invoke('get-session-stats');
      if (r.success) setStats(r.stats);
    } catch {
      // silent
    }
  }, []);

  // Load month sessions for calendar dots & overview
  const loadMonthCalendar = useCallback(async () => {
    try {
      const r = await ipcRenderer.invoke(
        'get-calendar-sessions',
        ymd(monthGridStart),
        ymd(monthGridEnd)
      );
      if (r.success) setMonthSessions(r.sessions || []);
    } catch {
      setMonthSessions([]);
    }
  }, [monthGridStart, monthGridEnd]);

  // Group month sessions by date string for calendar dots
  const monthSessionsByDate = useMemo(() => {
    const map = new Map<string, CalendarMonthSession[]>();
    for (const s of monthSessions) {
      if (!s.date) continue;
      const list = map.get(s.date) || [];
      list.push(s);
      map.set(s.date, list);
    }
    return map;
  }, [monthSessions]);

  // Load session list for the active tab or custom date
  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      if (tab === 'custom' && selectedCustomDate) {
        const r = await ipcRenderer.invoke('get-calendar-sessions', selectedCustomDate, selectedCustomDate);
        if (r.success) setSessions(r.sessions || []);
        else setSessions([]);
      } else if (tab === 'today') {
        const r = await ipcRenderer.invoke('get-today-sessions');
        if (r.success) setSessions(r.sessions || []);
        else setSessions([]);
      } else if (tab === 'upcoming') {
        const r = await ipcRenderer.invoke('get-upcoming-sessions', 14);
        if (r.success) setSessions(r.sessions || []);
        else setSessions([]);
      } else if (tab === 'overdue') {
        const r = await ipcRenderer.invoke('get-overdue-sessions');
        if (r.success) setSessions(r.sessions || []);
        else setSessions([]);
      }
    } catch {
      showToast('error', 'Failed to load sessions');
      setSessions([]);
    } finally {
      setLoading(false);
    }
  }, [tab, selectedCustomDate, showToast]);

  useEffect(() => {
    loadStats();
    loadMonthCalendar();
  }, [loadStats, loadMonthCalendar, refreshKey]);

  useEffect(() => {
    loadList();
  }, [loadList, refreshKey]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    setRefreshKey(k => k + 1);
    showToast('success', 'Attendance & schedule refreshed');
    setTimeout(() => setIsRefreshing(false), 600);
  };

  // Filter sessions by search query
  const filteredSessions = useMemo(() => {
    if (!searchQuery.trim()) return sessions;
    const q = searchQuery.toLowerCase();
    return sessions.filter(s => 
      (s.patientName && s.patientName.toLowerCase().includes(q)) ||
      (s.patientPhone && s.patientPhone.includes(q)) ||
      (s.patientUhid && s.patientUhid.toLowerCase().includes(q)) ||
      (s.treatmentName && s.treatmentName.toLowerCase().includes(q)) ||
      (s.invoiceNumber && s.invoiceNumber.toLowerCase().includes(q))
    );
  }, [sessions, searchQuery]);

  const handleQuickAttended = async (s: DashboardSession) => {
    try {
      const r = await ipcRenderer.invoke('mark-session-attended', s.id, null, null);
      if (r.success) {
        showToast('success', `Session ${s.sessionNumber} marked attended`);
        setRefreshKey(k => k + 1);
      } else {
        showToast('error', r.error || 'Failed to mark attended');
      }
    } catch {
      showToast('error', 'Failed to mark attended');
    }
  };

  const handleMarkNoShow = async (s: DashboardSession) => {
    try {
      const r = await ipcRenderer.invoke('mark-session-no-show', s.id);
      if (r.success) {
        showToast('success', `Session ${s.sessionNumber} marked as no-show`);
        setRefreshKey(k => k + 1);
      } else {
        showToast('error', r.error || 'Failed to mark no-show');
      }
    } catch {
      showToast('error', 'Failed to mark no-show');
    }
  };

  const handleOpenPatient = (patientId?: number) => {
    if (patientId !== undefined) {
      navigate(`/database-find?patientId=${patientId}`);
    }
  };

  const handleSelectDate = (dateStr: string) => {
    if (dateStr === todayDateStr) {
      setSelectedCustomDate(null);
      setTab('today');
    } else {
      setSelectedCustomDate(dateStr);
      setTab('custom');
    }
    if (isCalendarExpanded) {
      setIsCalendarExpanded(false);
    }
  };

  const handleReturnToToday = () => {
    setSelectedCustomDate(null);
    setTab('today');
    setCalendarCursor(startOfMonth(today));
    setWeekCursor(startOfWeek(today));
  };

  const handlePrevMonth = () => {
    const d = new Date(calendarCursor);
    d.setMonth(d.getMonth() - 1);
    setCalendarCursor(startOfMonth(d));
  };

  const handleNextMonth = () => {
    const d = new Date(calendarCursor);
    d.setMonth(d.getMonth() + 1);
    setCalendarCursor(startOfMonth(d));
  };

  const handlePrevWeek = () => {
    setWeekCursor(prev => addDays(prev, -7));
  };

  const handleNextWeek = () => {
    setWeekCursor(prev => addDays(prev, 7));
  };

  return (
    <>
      <PageHeader
        title="Attendance & Schedule Command Center"
        breadcrumb="Patients"
        icon={<div className="p-2 bg-indigo-100 text-indigo-700 rounded-lg"><CalendarDaysIcon className="w-5 h-5" /></div>}
        actions={
          <div className="flex items-center gap-2">
            {tab === 'custom' && selectedCustomDate && (
              <button
                onClick={handleReturnToToday}
                className="px-3.5 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/80 rounded-xl hover:bg-indigo-100 transition-colors flex items-center gap-1.5"
              >
                <SparklesIcon className="w-3.5 h-3.5" />
                Back to Today
              </button>
            )}
            <button
              onClick={() => setIsCalendarExpanded(true)}
              className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors flex items-center gap-1.5 shadow-2xs"
            >
              <ArrowsPointingOutIcon className="w-3.5 h-3.5" />
              Expand Calendar
            </button>
            <button
              onClick={handleRefresh}
              disabled={isRefreshing}
              className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-all shadow-2xs flex items-center gap-1.5 active:scale-95 disabled:opacity-70"
            >
              <ArrowPathIcon className={`w-3.5 h-3.5 text-slate-500 ${isRefreshing ? 'animate-spin text-indigo-600' : ''}`} />
              {isRefreshing ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        }
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Executive Stats Summary */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <StatCard label="Today's Bookings" value={stats?.today ?? 0} color="indigo" subtitle="Scheduled for today" />
          <StatCard label="Upcoming (14d)" value={stats?.upcoming ?? 0} color="emerald" subtitle="Next 14 days" />
          <StatCard label="Overdue" value={stats?.overdue ?? 0} color="rose" subtitle="Missed check-in" />
          <StatCard label="Attendance Rate" value={`${stats?.completionRate ?? 0}%`} color="emerald" subtitle="Patients showed up" />
          <StatCard label="No-Show Rate" value={`${stats?.noShowRate ?? 0}%`} color="orange" subtitle="Missed without leave" />
        </div>

        {/* Main Command Center: 2-Column Responsive Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          
          {/* Left Column: Attendance Queue & Instant Search (8 cols) */}
          <div className="lg:col-span-8 space-y-4">
            
            {/* Top Queue Controls & Live Search */}
            <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs space-y-3">
              
              {/* Tab Pills & Date Indicator */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    onClick={() => { setSelectedCustomDate(null); setTab('today'); }}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-xl border transition-all ${
                      tab === 'today'
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs shadow-indigo-200'
                        : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    Today
                  </button>
                  <button
                    onClick={() => { setSelectedCustomDate(null); setTab('upcoming'); }}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-xl border transition-all ${
                      tab === 'upcoming'
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs shadow-indigo-200'
                        : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    Upcoming (14d)
                  </button>
                  <button
                    onClick={() => { setSelectedCustomDate(null); setTab('overdue'); }}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-xl border transition-all ${
                      tab === 'overdue'
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs shadow-indigo-200'
                        : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    Overdue
                  </button>
                  {tab === 'custom' && selectedCustomDate && (
                    <span className="px-3.5 py-1.5 text-xs font-bold rounded-xl bg-purple-600 text-white border border-purple-600 shadow-xs shadow-purple-200 flex items-center gap-1">
                      <span>📅 {selectedCustomDate}</span>
                      <button onClick={handleReturnToToday} className="ml-1 hover:opacity-80">
                        <XMarkIcon className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  )}
                </div>

                {/* Queue Count */}
                <div className="text-xs font-semibold text-slate-500">
                  {filteredSessions.length} patient{filteredSessions.length === 1 ? '' : 's'} in queue
                </div>
              </div>

              {/* Instant Search Bar */}
              <div className="relative">
                <MagnifyingGlassIcon className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Search by patient name, phone, UHID, or treatment..."
                  className="w-full pl-10 pr-4 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-indigo-400 focus:border-indigo-400 transition-all text-slate-800 placeholder-slate-400"
                />
                {searchQuery && (
                  <button 
                    onClick={() => setSearchQuery('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1"
                  >
                    <XMarkIcon className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Patients Queue List */}
            {loading ? (
              <div className="flex justify-center py-20 bg-white rounded-2xl border border-slate-200/80">
                <div className="w-7 h-7 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
              </div>
            ) : filteredSessions.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200/80 p-12 text-center">
                <div className="w-14 h-14 bg-indigo-50 text-indigo-500 rounded-full flex items-center justify-center mx-auto mb-3">
                  <CalendarDaysIcon className="w-7 h-7" />
                </div>
                <h3 className="text-base font-bold text-slate-800 mb-1">
                  {searchQuery ? 'No matching patients found' : tab === 'today' ? 'No sessions scheduled for today' : tab === 'custom' ? `No sessions on ${selectedCustomDate}` : `No ${tab} sessions`}
                </h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  {searchQuery ? 'Try searching with a different name or phone number.' : 'Select a date on the mini-calendar or generate new treatment invoices.'}
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredSessions.map(s => {
                  const status = sessionStatusBadge(s);
                  const formattedDate = s.date
                    ? new Date(s.date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
                    : 'Unscheduled';

                  return (
                    <div
                      key={s.id}
                      className="bg-white border border-slate-200/80 hover:border-slate-300 rounded-2xl p-4 shadow-2xs hover:shadow-xs transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      {/* Left: Patient Avatar & Details */}
                      <div className="flex items-center gap-3.5 min-w-0 flex-1">
                        <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center font-bold text-indigo-700 text-sm shrink-0">
                          {s.patientName ? s.patientName.charAt(0).toUpperCase() : <UserIcon className="w-5 h-5 text-indigo-400" />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 mb-0.5">
                            <button
                              onClick={() => handleOpenPatient(s.patientId)}
                              className="font-bold text-slate-900 hover:text-indigo-600 transition-colors truncate text-left text-sm"
                            >
                              {s.patientName || 'Unknown Patient'}
                            </button>
                            <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md ${status.cls}`}>
                              {status.label}
                            </span>
                          </div>
                          
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                            <span className="font-semibold text-slate-700">{s.treatmentName}</span>
                            <span className="w-1 h-1 rounded-full bg-slate-300" />
                            <span>Session {s.sessionNumber === -1 ? 'Holiday' : s.sessionNumber}{s.totalSessions ? ` of ${s.totalSessions}` : ''}</span>
                            {s.invoiceNumber && (
                              <>
                                <span className="w-1 h-1 rounded-full bg-slate-300" />
                                <span className="font-mono text-slate-400">INV #{s.invoiceNumber}</span>
                              </>
                            )}
                            {s.patientPhone && (
                              <>
                                <span className="w-1 h-1 rounded-full bg-slate-300" />
                                <span>{s.patientPhone}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Right: Date & 1-Click Action Buttons */}
                      <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                        <div className="text-right hidden md:block">
                          <div className="text-xs font-bold text-slate-700">{formattedDate}</div>
                          {s.painBefore !== null && (
                            <div className="text-[10px] font-semibold text-emerald-600">
                              Pain: {s.painBefore} → {s.painAfter}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => handleQuickAttended(s)}
                            disabled={s.attended === 1 || s.isHoliday === 1}
                            className={`px-3 py-1.5 text-xs font-semibold rounded-xl border transition-all flex items-center gap-1 ${
                              s.attended === 1
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 opacity-60 cursor-not-allowed'
                                : s.isHoliday === 1
                                ? 'bg-slate-50 text-slate-400 border-slate-200 opacity-50 cursor-not-allowed'
                                : 'bg-emerald-600 text-white hover:bg-emerald-500 border-emerald-600 shadow-2xs'
                            }`}
                            title={s.isHoliday === 1 ? 'Holiday/leave rows cannot be marked attended' : 'Mark patient as attended'}
                          >
                            <CheckIcon className="w-3.5 h-3.5" />
                            {s.attended === 1 ? 'Attended' : 'Mark Attended'}
                          </button>

                          <button
                            onClick={() => handleMarkNoShow(s)}
                            disabled={s.isHoliday === 1 || s.noShow === 1 || s.attended === 1 || s.cancelled === 1}
                            className="px-3 py-1.5 text-xs font-semibold text-orange-700 bg-orange-50 border border-orange-200/80 hover:bg-orange-100 rounded-xl transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            title={s.isHoliday === 1 ? 'Holiday/leave rows cannot be marked no-show' : 'Mark as no-show'}
                          >
                            No-show
                          </button>

                          <button
                            onClick={() => setEditingSession({
                              session: {
                                id: s.id,
                                treatmentId: s.treatmentId || 0,
                                sessionNumber: s.sessionNumber,
                                date: s.date,
                                attended: s.attended,
                                painBefore: s.painBefore,
                                painAfter: s.painAfter,
                                notes: s.notes,
                                exercisesPerformed: '',
                                progress: s.progress || null,
                                rescheduledDate: null,
                                cancelled: s.cancelled,
                                noShow: s.noShow,
                                isHoliday: s.isHoliday,
                                syncStatus: (s.syncStatus as any) || 'SYNCED',
                                createdAt: new Date().toISOString(),
                                updatedAt: new Date().toISOString(),
                              },
                              treatmentName: s.treatmentName || 'Treatment',
                            })}
                            className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-xl transition-colors"
                            title="Open full session log modal"
                          >
                            Log Details
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Column: Interactive Dockable Mini-Calendar (4 cols) */}
          <div className="lg:col-span-4 bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs space-y-4 sticky top-6">
            
            {/* Calendar Widget Header */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-1.5">
                <CalendarDaysIcon className="w-5 h-5 text-indigo-600" />
                <h3 className="text-sm font-bold text-slate-800">
                  {MONTH_NAMES[calendarCursor.getMonth()]} {calendarCursor.getFullYear()}
                </h3>
              </div>

              <div className="flex items-center gap-1">
                <button
                  onClick={handlePrevMonth}
                  className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors"
                  title="Previous Month"
                >
                  <ChevronLeftIcon className="w-4 h-4" />
                </button>
                <button
                  onClick={handleNextMonth}
                  className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors"
                  title="Next Month"
                >
                  <ChevronRightIcon className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setIsCalendarExpanded(true)}
                  className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors ml-1"
                  title="Enlarge Calendar"
                >
                  <ArrowsPointingOutIcon className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Mini-Calendar Days Matrix */}
            <div>
              {/* Weekday headers */}
              <div className="grid grid-cols-7 gap-1 text-center mb-1">
                {WEEKDAY_LABELS_SHORT.map(d => (
                  <div key={d} className="text-[11px] font-bold text-slate-400 py-1">
                    {d}
                  </div>
                ))}
              </div>

              {/* Day cells */}
              <div className="grid grid-cols-7 gap-1">
                {miniCalendarDays.map(d => {
                  const dateStr = ymd(d);
                  const isCurrentMonth = d.getMonth() === calendarCursor.getMonth();
                  const isToday = dateStr === todayDateStr;
                  const isSelected = selectedCustomDate === dateStr || (tab === 'today' && isToday && !selectedCustomDate);
                  const daySessions = monthSessionsByDate.get(dateStr) || [];
                  const count = daySessions.length;

                  // Dot flags
                  const hasAttended = daySessions.some(x => x.attended === 1);
                  const hasPending = daySessions.some(x => x.attended === 0 && x.cancelled === 0 && x.noShow === 0 && x.isHoliday === 0);
                  const hasHoliday = daySessions.some(x => x.isHoliday === 1);
                  const hasNoShow = daySessions.some(x => x.noShow === 1);

                  return (
                    <button
                      key={dateStr}
                      onClick={() => handleSelectDate(dateStr)}
                      className={`h-11 rounded-xl p-1 text-xs font-semibold flex flex-col items-center justify-between transition-all relative ${
                        isSelected
                          ? 'bg-indigo-600 text-white font-bold shadow-xs shadow-indigo-300'
                          : isToday
                          ? 'bg-indigo-50 text-indigo-700 font-bold border border-indigo-200'
                          : isCurrentMonth
                          ? 'text-slate-700 hover:bg-slate-100'
                          : 'text-slate-300 hover:bg-slate-50'
                      }`}
                      title={`${dateStr}: ${count} session(s)`}
                    >
                      <span className="text-[11px] leading-tight">{d.getDate()}</span>
                      
                      {/* Activity indicator dots */}
                      <div className="flex items-center gap-0.5 h-1.5 mb-0.5">
                        {hasAttended && <span className={`w-1 h-1 rounded-full ${isSelected ? 'bg-emerald-300' : 'bg-emerald-500'}`} />}
                        {hasPending && <span className={`w-1 h-1 rounded-full ${isSelected ? 'bg-amber-300' : 'bg-amber-500'}`} />}
                        {hasNoShow && <span className={`w-1 h-1 rounded-full ${isSelected ? 'bg-orange-300' : 'bg-orange-500'}`} />}
                        {hasHoliday && <span className={`w-1 h-1 rounded-full ${isSelected ? 'bg-purple-300' : 'bg-purple-500'}`} />}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Mini Legend */}
            <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between text-[11px] text-slate-500 px-1">
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-emerald-500" /> Attended
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-amber-500" /> Pending
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-orange-500" /> No-show
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-purple-500" /> Holiday
              </span>
            </div>

            {/* Quick Button to Jump to Clinic Schedule */}
            <button
              onClick={() => setIsCalendarExpanded(true)}
              className="w-full py-2.5 text-xs font-bold text-indigo-700 bg-indigo-50/70 border border-indigo-200/80 hover:bg-indigo-100 rounded-xl transition-colors flex items-center justify-center gap-1.5"
            >
              <CalendarDaysIcon className="w-4 h-4" />
              View Full Month Timetable
            </button>
          </div>
        </div>
      </div>

      {/* Enlarged Full-Screen Calendar Modal */}
      {isCalendarExpanded && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-900/60">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden">
            
            {/* Modal Top Header Bar */}
            <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50/80 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-indigo-600 text-white rounded-2xl flex items-center justify-center shadow-md shadow-indigo-200 shrink-0">
                  <CalendarDaysIcon className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                    {expandedViewMode === 'month' 
                      ? `${MONTH_NAMES[calendarCursor.getMonth()]} ${calendarCursor.getFullYear()}`
                      : `Week of ${weekDays[0].toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – ${weekDays[6].toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`}
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-100">
                      Clinic Timetable
                    </span>
                  </h3>
                  <p className="text-xs text-slate-500">Click any date or appointment card to drill down and manage check-ins.</p>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {/* Month / Week View Mode Selector */}
                <div className="flex items-center bg-slate-200/70 rounded-xl p-0.5 border border-slate-200">
                  <button
                    onClick={() => setExpandedViewMode('month')}
                    className={`px-3.5 py-1.5 text-xs font-bold rounded-lg transition-colors ${
                      expandedViewMode === 'month' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Month View
                  </button>
                  <button
                    onClick={() => setExpandedViewMode('week')}
                    className={`px-3.5 py-1.5 text-xs font-bold rounded-lg transition-colors ${
                      expandedViewMode === 'week' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Week View
                  </button>
                </div>

                <div className="h-6 w-px bg-slate-200 mx-1 hidden sm:block" />

                {/* Quick Today Jump Button */}
                <button
                  onClick={() => {
                    setCalendarCursor(startOfMonth(today));
                    setWeekCursor(startOfWeek(today));
                  }}
                  className="px-3 py-1.5 text-xs font-bold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition-colors shadow-2xs"
                >
                  Today
                </button>

                {/* Navigation Arrows */}
                <div className="flex items-center bg-white border border-slate-200 rounded-xl p-0.5 shadow-2xs">
                  <button
                    onClick={expandedViewMode === 'month' ? handlePrevMonth : handlePrevWeek}
                    className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                    title={expandedViewMode === 'month' ? 'Previous Month' : 'Previous Week'}
                  >
                    <ChevronLeftIcon className="w-4 h-4" />
                  </button>
                  <button
                    onClick={expandedViewMode === 'month' ? handleNextMonth : handleNextWeek}
                    className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                    title={expandedViewMode === 'month' ? 'Next Month' : 'Next Week'}
                  >
                    <ChevronRightIcon className="w-4 h-4" />
                  </button>
                </div>

                {/* Close Button */}
                <button
                  onClick={() => setIsCalendarExpanded(false)}
                  className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-xl transition-colors ml-1"
                  title="Close Calendar Modal"
                >
                  <XMarkIcon className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Modal Calendar Grid Content */}
            <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 bg-slate-50/60">
              
              {expandedViewMode === 'month' ? (
                /* Month View Grid */
                <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
                  {/* Weekday labels */}
                  <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50/90">
                    {WEEKDAY_LABELS_FULL.map(d => (
                      <div key={d} className="py-2.5 text-center text-[11px] font-extrabold text-slate-600 uppercase tracking-wider border-r last:border-r-0 border-slate-200/60">
                        {d}
                      </div>
                    ))}
                  </div>

                  {/* 42 Day Grid Cells */}
                  <div className="grid grid-cols-7 divide-x divide-y divide-slate-100">
                    {miniCalendarDays.map(d => {
                      const dateStr = ymd(d);
                      const isCurrentMonth = d.getMonth() === calendarCursor.getMonth();
                      const isToday = dateStr === todayDateStr;
                      const daySessions = monthSessionsByDate.get(dateStr) || [];
                      const attendedCount = daySessions.filter(x => x.attended === 1).length;

                      return (
                        <div
                          key={dateStr}
                          onClick={() => handleSelectDate(dateStr)}
                          className={`min-h-26 p-2 flex flex-col justify-between transition-colors duration-75 cursor-pointer ${
                            isToday 
                              ? 'bg-indigo-50/40 hover:bg-indigo-50/70 ring-1 ring-inset ring-indigo-300' 
                              : isCurrentMonth 
                              ? 'bg-white hover:bg-slate-50' 
                              : 'bg-slate-50/40 text-slate-400 hover:bg-slate-100/60'
                          }`}
                        >
                          {/* Date Header Row */}
                          <div className="flex items-center justify-between mb-1">
                            {isToday ? (
                              <span className="w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center font-bold text-[11px] shadow-2xs">
                                {d.getDate()}
                              </span>
                            ) : (
                              <span className={`text-xs font-bold ${isCurrentMonth ? 'text-slate-800' : 'text-slate-400'}`}>
                                {d.getDate()}
                              </span>
                            )}

                            {daySessions.length > 0 && (
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600">
                                {attendedCount > 0 ? `✓ ${attendedCount}/${daySessions.length}` : `${daySessions.length} booked`}
                              </span>
                            )}
                          </div>

                          {/* Sessions Chip Stack (Clean non-nested layout) */}
                          <div className="space-y-1">
                            {daySessions.slice(0, 2).map(s => {
                              let chipStyle = 'bg-amber-50 text-amber-900 border-amber-300';
                              if (s.attended === 1) chipStyle = 'bg-emerald-50 text-emerald-900 border-emerald-300';
                              else if (s.isHoliday === 1) chipStyle = 'bg-purple-50 text-purple-900 border-purple-300';
                              else if (s.noShow === 1) chipStyle = 'bg-orange-50 text-orange-900 border-orange-300';
                              else if (s.cancelled === 1) chipStyle = 'bg-rose-50 text-rose-900 border-rose-300';

                              return (
                                <div
                                  key={s.id}
                                  className={`text-[10px] font-medium px-1.5 py-0.5 rounded border-l-2 truncate ${chipStyle}`}
                                  title={`${s.patientName || 'Patient'} - ${s.treatmentName || 'Treatment'}`}
                                >
                                  <span className="font-bold mr-1">{s.patientName ? s.patientName.split(' ')[0] : 'Patient'}</span>
                                  <span className="opacity-75">· S{s.sessionNumber === -1 ? 'Leave' : s.sessionNumber}</span>
                                </div>
                              );
                            })}
                            {daySessions.length > 2 && (
                              <div className="text-[9px] font-bold text-indigo-600 pl-0.5">
                                +{daySessions.length - 2} more
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                /* Week View Grid (7 Full Columns) */
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
                  {weekDays.map(d => {
                    const dateStr = ymd(d);
                    const isToday = dateStr === todayDateStr;
                    const daySessions = monthSessionsByDate.get(dateStr) || [];

                    return (
                      <div
                        key={dateStr}
                        className={`bg-white rounded-2xl border p-3 flex flex-col justify-between shadow-2xs transition-colors ${
                          isToday ? 'border-indigo-300 ring-2 ring-indigo-500/20 bg-indigo-50/20' : 'border-slate-200'
                        }`}
                      >
                        {/* Day Card Header */}
                        <div className="pb-2.5 border-b border-slate-100 mb-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-extrabold text-slate-400 uppercase tracking-wider">
                              {d.toLocaleDateString('en-IN', { weekday: 'short' })}
                            </span>
                            {isToday && (
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-600 text-white uppercase">
                                Today
                              </span>
                            )}
                          </div>
                          <div className="text-base font-extrabold text-slate-800 mt-0.5">
                            {d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                          </div>
                          <div className="text-[11px] font-medium text-slate-500 mt-0.5">
                            {daySessions.length} patient{daySessions.length === 1 ? '' : 's'}
                          </div>
                        </div>

                        {/* List of Patients for Day */}
                        <div className="space-y-2 flex-1">
                          {daySessions.length === 0 ? (
                            <div className="py-8 text-center text-slate-300 text-xs font-medium">
                              No sessions
                            </div>
                          ) : (
                            daySessions.map(s => {
                              const badge = sessionStatusBadge(s);
                              return (
                                <div
                                  key={s.id}
                                  onClick={() => handleSelectDate(dateStr)}
                                  className="p-2.5 rounded-xl border border-slate-200/80 bg-slate-50/50 hover:bg-indigo-50/50 hover:border-indigo-200 transition-colors cursor-pointer space-y-1"
                                >
                                  <div className="flex items-center justify-between gap-1">
                                    <div className="font-bold text-xs text-slate-800 truncate">
                                      {s.patientName || 'Unknown Patient'}
                                    </div>
                                    <span className={`text-[9px] font-bold uppercase px-1.5 py-0.2 rounded ${badge.cls}`}>
                                      {badge.label}
                                    </span>
                                  </div>
                                  <div className="text-[10px] text-slate-500 truncate">
                                    {s.treatmentName} · S{s.sessionNumber === -1 ? 'Leave' : s.sessionNumber}
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </div>

                        {/* Drill down footer button */}
                        <button
                          onClick={() => handleSelectDate(dateStr)}
                          className="mt-3 w-full py-1.5 text-[11px] font-bold text-indigo-600 bg-indigo-50/80 hover:bg-indigo-100 rounded-xl transition-colors text-center"
                        >
                          Open Day Queue →
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Modal Bottom Footer & Legend */}
            <div className="px-6 py-3.5 border-t border-slate-100 bg-white flex flex-col sm:flex-row items-center justify-between gap-3 shrink-0 text-xs text-slate-500">
              <div className="flex items-center gap-4 flex-wrap">
                <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> Attended</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-amber-500" /> Pending</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-orange-500" /> No-show</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-purple-500" /> Holiday / Leave</span>
              </div>
              <button
                onClick={() => setIsCalendarExpanded(false)}
                className="px-5 py-2 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors shadow-2xs"
              >
                Close Calendar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Session Log Modal */}
      {editingSession && (
        <SessionLogModal
          session={editingSession.session}
          treatmentName={editingSession.treatmentName}
          onClose={() => setEditingSession(null)}
          onSaved={() => {
            setEditingSession(null);
            handleRefresh();
          }}
        />
      )}
    </>
  );
}

function StatCard({ label, value, color, subtitle }: { label: string; value: number | string; color: 'indigo' | 'emerald' | 'rose' | 'orange'; subtitle?: string }) {
  const colorMap = {
    indigo: 'text-indigo-600',
    emerald: 'text-emerald-600',
    rose: 'text-rose-600',
    orange: 'text-orange-600',
  };
  return (
    <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
      <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">{label}</div>
      <div className={`text-2xl font-extrabold mb-0.5 ${colorMap[color]}`}>{value}</div>
      {subtitle && <div className="text-[11px] font-medium text-slate-400">{subtitle}</div>}
    </div>
  );
}
