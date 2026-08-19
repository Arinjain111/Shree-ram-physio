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
  todayTreatments?: number;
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

  // Group sessions by patient visit (patientId + date)
  const patientVisits = useMemo(() => {
    const map = new Map<string, {
      key: string;
      patientId?: number;
      patientName: string;
      patientPhone?: string | null;
      patientUhid?: string | null;
      patientGender?: string | null;
      patientAge?: number | null;
      date: string | null;
      invoiceNumbers: string[];
      sessions: DashboardSession[];
      allAttended: boolean;
      partiallyAttended: boolean;
      allNoShow: boolean;
      allCancelled: boolean;
      allHoliday: boolean;
      hasPending: boolean;
      status: { label: string; cls: string };
    }>();

    for (const s of filteredSessions) {
      const pId = s.patientId ?? 0;
      const dateKey = s.date || 'unscheduled';
      const groupKey = `${pId}_${dateKey}`;

      if (!map.has(groupKey)) {
        map.set(groupKey, {
          key: groupKey,
          patientId: s.patientId,
          patientName: s.patientName || 'Unknown Patient',
          patientPhone: s.patientPhone,
          patientUhid: s.patientUhid,
          patientGender: s.patientGender,
          patientAge: s.patientAge,
          date: s.date,
          invoiceNumbers: s.invoiceNumber ? [s.invoiceNumber] : [],
          sessions: [s],
          allAttended: false,
          partiallyAttended: false,
          allNoShow: false,
          allCancelled: false,
          allHoliday: false,
          hasPending: true,
          status: { label: 'Pending', cls: 'bg-amber-100 text-amber-800 border border-amber-200' }
        });
      } else {
        const group = map.get(groupKey)!;
        group.sessions.push(s);
        if (s.invoiceNumber && !group.invoiceNumbers.includes(s.invoiceNumber)) {
          group.invoiceNumbers.push(s.invoiceNumber);
        }
      }
    }

    const groups = [];
    for (const group of map.values()) {
      const attendedCount = group.sessions.filter(s => s.attended === 1).length;
      const noShowCount = group.sessions.filter(s => s.noShow === 1).length;
      const cancelledCount = group.sessions.filter(s => s.cancelled === 1).length;
      const holidayCount = group.sessions.filter(s => s.isHoliday === 1).length;
      const total = group.sessions.length;

      const allAttended = attendedCount === total && total > 0;
      const partiallyAttended = attendedCount > 0 && attendedCount < total;
      const allNoShow = noShowCount === total && total > 0;
      const allCancelled = cancelledCount === total && total > 0;
      const allHoliday = holidayCount === total && total > 0;
      const hasPending = group.sessions.some(s => s.attended === 0 && s.noShow === 0 && s.cancelled === 0 && s.isHoliday === 0);

      let status = { label: 'Pending', cls: 'bg-amber-100 text-amber-800 border border-amber-200' };
      if (allAttended) {
        status = { label: 'Attended', cls: 'bg-emerald-100 text-emerald-800 border border-emerald-200' };
      } else if (partiallyAttended) {
        status = { label: `${attendedCount}/${total} Attended`, cls: 'bg-teal-100 text-teal-800 border border-teal-200' };
      } else if (allHoliday) {
        status = { label: 'Holiday', cls: 'bg-purple-100 text-purple-800 border border-purple-200' };
      } else if (allNoShow) {
        status = { label: 'No-show', cls: 'bg-orange-100 text-orange-800 border border-orange-200' };
      } else if (allCancelled) {
        status = { label: 'Cancelled', cls: 'bg-rose-100 text-rose-800 border border-rose-200' };
      }

      group.allAttended = allAttended;
      group.partiallyAttended = partiallyAttended;
      group.allNoShow = allNoShow;
      group.allCancelled = allCancelled;
      group.allHoliday = allHoliday;
      group.hasPending = hasPending;
      group.status = status;

      groups.push(group);
    }

    return groups;
  }, [filteredSessions]);

  // Mark ALL treatments for this patient on this date as attended in one click
  const handleMarkPatientAttended = async (visit: typeof patientVisits[0]) => {
    if (!visit.patientId || !visit.date) {
      showToast('error', 'Patient ID or date missing');
      return;
    }
    try {
      const r = await ipcRenderer.invoke('mark-patient-date-attended', visit.patientId, visit.date);
      if (r.success) {
        showToast('success', `Marked attendance for all ${r.count} treatment${r.count === 1 ? '' : 's'} of ${visit.patientName}`);
        setRefreshKey(k => k + 1);
      } else {
        showToast('error', r.error || 'Failed to mark attendance');
      }
    } catch {
      showToast('error', 'Failed to mark attendance');
    }
  };

  // Mark ALL treatments for this patient on this date as no-show
  const handleMarkPatientNoShow = async (visit: typeof patientVisits[0]) => {
    if (!visit.patientId || !visit.date) {
      showToast('error', 'Patient ID or date missing');
      return;
    }
    try {
      const r = await ipcRenderer.invoke('mark-patient-date-no-show', visit.patientId, visit.date);
      if (r.success) {
        showToast('success', `Marked all treatments for ${visit.patientName} as no-show`);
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
          <StatCard 
            label="Today's Bookings" 
            value={stats?.today ?? 0} 
            color="indigo" 
            subtitle={stats?.todayTreatments ? `${stats.todayTreatments} treatments scheduled` : 'Scheduled for today'} 
          />
          <StatCard 
            label="Upcoming (14d)" 
            value={stats?.upcoming ?? 0} 
            color="emerald" 
            subtitle="Next 14 days visits" 
          />
          <StatCard 
            label="Overdue" 
            value={stats?.overdue ?? 0} 
            color="rose" 
            subtitle="Missed check-in" 
          />
          <StatCard 
            label="Attendance Rate" 
            value={`${stats?.completionRate ?? 0}%`} 
            color="emerald" 
            subtitle="Patient visits attended" 
          />
          <StatCard 
            label="No-Show Rate" 
            value={`${stats?.noShowRate ?? 0}%`} 
            color="orange" 
            subtitle="Missed without leave" 
          />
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
                  {patientVisits.length} patient{patientVisits.length === 1 ? '' : 's'} in queue ({filteredSessions.length} treatment{filteredSessions.length === 1 ? '' : 's'})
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
            ) : patientVisits.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200/80 p-12 text-center">
                <div className="w-14 h-14 bg-indigo-50 text-indigo-500 rounded-full flex items-center justify-center mx-auto mb-3">
                  <CalendarDaysIcon className="w-7 h-7" />
                </div>
                <h3 className="text-base font-bold text-slate-800 mb-1">
                  {searchQuery ? 'No matching patients found' : tab === 'today' ? 'No patient appointments scheduled for today' : tab === 'custom' ? `No appointments on ${selectedCustomDate}` : `No ${tab} appointments`}
                </h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  {searchQuery ? 'Try searching with a different name or phone number.' : 'Select a date on the mini-calendar or generate new treatment invoices.'}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {patientVisits.map(visit => {
                  const formattedDate = visit.date
                    ? new Date(visit.date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
                    : 'Unscheduled';

                  return (
                    <div
                      key={visit.key}
                      className="bg-white border border-slate-200/80 hover:border-slate-300 rounded-2xl p-4 shadow-2xs hover:shadow-xs transition-all space-y-3"
                    >
                      {/* Top Row: Patient Info & Action Buttons */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        {/* Left: Patient Avatar & Details */}
                        <div className="flex items-center gap-3.5 min-w-0 flex-1">
                          <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center font-bold text-indigo-700 text-sm shrink-0">
                            {visit.patientName ? visit.patientName.charAt(0).toUpperCase() : <UserIcon className="w-5 h-5 text-indigo-400" />}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 mb-0.5">
                              <button
                                onClick={() => handleOpenPatient(visit.patientId)}
                                className="font-bold text-slate-900 hover:text-indigo-600 transition-colors truncate text-left text-sm"
                              >
                                {visit.patientName}
                              </button>
                              <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md ${visit.status.cls}`}>
                                {visit.status.label}
                              </span>
                            </div>
                            
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                              {visit.patientPhone && <span>{visit.patientPhone}</span>}
                              {visit.patientUhid && (
                                <>
                                  <span className="w-1 h-1 rounded-full bg-slate-300" />
                                  <span className="font-mono text-slate-500">{visit.patientUhid}</span>
                                </>
                              )}
                              {visit.invoiceNumbers.length > 0 && (
                                <>
                                  <span className="w-1 h-1 rounded-full bg-slate-300" />
                                  <span className="font-mono text-slate-400">
                                    INV #{visit.invoiceNumbers.join(', #')}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Right: Date & 1-Click Patient Attendance Actions */}
                        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                          <div className="text-right hidden md:block mr-1">
                            <div className="text-xs font-bold text-slate-700">{formattedDate}</div>
                            <div className="text-[11px] font-medium text-slate-400">
                              {visit.sessions.length} treatment{visit.sessions.length === 1 ? '' : 's'}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5">
                            {/* 1-Click Mark All Treatments Attended */}
                            <button
                              onClick={() => handleMarkPatientAttended(visit)}
                              disabled={visit.allAttended || visit.allHoliday}
                              className={`px-3.5 py-1.5 text-xs font-semibold rounded-xl border transition-all flex items-center gap-1.5 ${
                                visit.allAttended
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 opacity-70 cursor-not-allowed'
                                  : visit.allHoliday
                                  ? 'bg-slate-50 text-slate-400 border-slate-200 opacity-50 cursor-not-allowed'
                                  : 'bg-emerald-600 text-white hover:bg-emerald-500 border-emerald-600 shadow-2xs active:scale-95'
                              }`}
                              title={visit.allAttended ? 'All treatments attended' : 'Mark patient attendance for all scheduled treatments'}
                            >
                              <CheckIcon className="w-3.5 h-3.5" />
                              {visit.allAttended ? 'Attended' : 'Mark Attended'}
                            </button>

                            {/* Mark All No-Show */}
                            <button
                              onClick={() => handleMarkPatientNoShow(visit)}
                              disabled={visit.allHoliday || visit.allNoShow || visit.allAttended || visit.allCancelled}
                              className="px-3 py-1.5 text-xs font-semibold text-orange-700 bg-orange-50 border border-orange-200/80 hover:bg-orange-100 rounded-xl transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                              title="Mark patient as no-show for all treatments"
                            >
                              No-show
                            </button>

                            {/* Log Details Modal */}
                            <button
                              onClick={() => {
                                const s = visit.sessions[0];
                                if (s) {
                                  setEditingSession({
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
                                  });
                                }
                              }}
                              className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-xl transition-colors"
                              title="Open session log modal"
                            >
                              Log Details
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Bottom Row: Prescribed Treatments Chips with Individual Status */}
                      <div className="pt-2 border-t border-slate-100">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-slate-400 mr-1">Treatments:</span>
                          {visit.sessions.map(s => {
                            const isSessAttended = s.attended === 1;
                            const isSessHoliday = s.isHoliday === 1;
                            const isSessNoShow = s.noShow === 1;
                            const isSessCancelled = s.cancelled === 1;

                            return (
                              <button
                                key={s.id}
                                type="button"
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
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-all cursor-pointer hover:shadow-2xs active:scale-95 ${
                                  isSessAttended
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                                    : isSessNoShow
                                    ? 'bg-orange-50 text-orange-800 border-orange-200 hover:bg-orange-100'
                                    : isSessHoliday
                                    ? 'bg-purple-50 text-purple-800 border-purple-200 hover:bg-purple-100'
                                    : isSessCancelled
                                    ? 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
                                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                                }`}
                                title="Click to view/edit treatment session details"
                              >
                                <span className="font-semibold">{s.treatmentName}</span>
                                <span className="text-[10px] text-slate-400 font-normal">
                                  (S{s.sessionNumber === -1 ? 'Hol' : s.sessionNumber}{s.totalSessions ? `/${s.totalSessions}` : ''})
                                </span>
                                {isSessAttended && <CheckIcon className="w-3.5 h-3.5 text-emerald-600 stroke-[2.5]" />}
                                {isSessNoShow && <span className="text-[10px] text-orange-600 font-bold">No-show</span>}
                                {s.painBefore !== null && s.painAfter !== null && (
                                  <span className="text-[10px] text-emerald-600 font-medium ml-0.5">
                                    Pain: {s.painBefore}→{s.painAfter}
                                  </span>
                                )}
                              </button>
                            );
                          })}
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
                  const isPast = dateStr < todayDateStr;
                  const isSelected = selectedCustomDate === dateStr || (tab === 'today' && isToday && !selectedCustomDate);
                  const daySessions = monthSessionsByDate.get(dateStr) || [];
                  const count = daySessions.length;

                  // Status breakdown for this day
                  const attendedCount = daySessions.filter(x => x.attended === 1).length;
                  const pendingCount = daySessions.filter(x => x.attended === 0 && x.cancelled === 0 && x.noShow === 0 && x.isHoliday === 0).length;
                  const holidayCount = daySessions.filter(x => x.isHoliday === 1).length;
                  const noShowCount = daySessions.filter(x => x.noShow === 1).length;

                  const isCompleted = count > 0 && attendedCount === count;
                  const isOverdue = count > 0 && isPast && (pendingCount > 0 || (noShowCount > 0 && attendedCount === 0));
                  const isPendingUpcoming = count > 0 && !isPast && pendingCount > 0;
                  const isHolidayDay = count > 0 && holidayCount === count;
                  const isNonTreatment = count === 0;

                  // Determine visible background and border color classes
                  let dayStyle = 'bg-slate-50/40 text-slate-400 hover:bg-slate-100 border border-slate-100/60';
                  if (isSelected) {
                    dayStyle = 'bg-indigo-600 text-white font-bold shadow-xs shadow-indigo-300 ring-2 ring-indigo-400';
                  } else if (isCompleted) {
                    dayStyle = 'bg-emerald-50/90 text-emerald-900 border border-emerald-300/90 hover:bg-emerald-100 font-bold';
                  } else if (isOverdue) {
                    dayStyle = 'bg-rose-50/90 text-rose-900 border border-rose-300/90 hover:bg-rose-100 font-bold';
                  } else if (isPendingUpcoming) {
                    dayStyle = isToday
                      ? 'bg-amber-50 text-amber-900 border-2 border-amber-400 font-bold hover:bg-amber-100'
                      : 'bg-amber-50/80 text-amber-900 border border-amber-300/80 hover:bg-amber-100 font-bold';
                  } else if (isHolidayDay) {
                    dayStyle = 'bg-purple-50/90 text-purple-900 border border-purple-300/90 hover:bg-purple-100 font-bold';
                  } else if (isToday) {
                    dayStyle = 'bg-indigo-50/80 text-indigo-900 border-2 border-indigo-400 font-bold hover:bg-indigo-100';
                  } else if (isCurrentMonth) {
                    dayStyle = 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200/70';
                  }

                  return (
                    <button
                      key={dateStr}
                      onClick={() => handleSelectDate(dateStr)}
                      className={`h-11 rounded-xl p-1 text-xs flex flex-col items-center justify-between transition-all relative ${dayStyle}`}
                      title={
                        isNonTreatment 
                          ? `${dateStr}: No scheduled treatments` 
                          : isCompleted 
                          ? `${dateStr}: All ${count} treatment(s) completed` 
                          : isOverdue 
                          ? `${dateStr}: ${pendingCount || noShowCount} overdue/missed treatment(s)` 
                          : `${dateStr}: ${count} session(s) (${pendingCount} pending)`
                      }
                    >
                      <div className="flex items-center justify-between w-full px-0.5">
                        <span className={`text-[11px] leading-tight ${isSelected ? 'text-white' : ''}`}>
                          {d.getDate()}
                        </span>
                        {/* Status chip or icon */}
                        {isCompleted && !isSelected && (
                          <span className="text-[9px] text-emerald-700 font-bold">✓</span>
                        )}
                        {isOverdue && !isSelected && (
                          <span className="text-[9px] text-rose-600 font-extrabold">!</span>
                        )}
                      </div>
                      
                      {/* Activity indicator bar / dots */}
                      <div className="flex items-center gap-0.5 h-1.5 mb-0.5">
                        {isCompleted && <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-white' : 'bg-emerald-500'}`} />}
                        {isOverdue && <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-white' : 'bg-rose-500'}`} />}
                        {isPendingUpcoming && <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-white' : 'bg-amber-500'}`} />}
                        {isHolidayDay && <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-white' : 'bg-purple-500'}`} />}
                        {isNonTreatment && isCurrentMonth && (
                          <span className="w-1 h-0.5 rounded-full bg-slate-200" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Mini Legend with Clear Descriptions */}
            <div className="pt-3 border-t border-slate-100 grid grid-cols-2 gap-y-1.5 gap-x-2 text-[11px] text-slate-600 px-1">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-md bg-emerald-100 border border-emerald-400" /> Completed
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-md bg-rose-100 border border-rose-400" /> Overdue / Missed
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-md bg-amber-100 border border-amber-400" /> Pending Days
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-md bg-slate-100 border border-slate-300" /> Non-Treatment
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
                      const isPast = dateStr < todayDateStr;
                      const daySessions = monthSessionsByDate.get(dateStr) || [];
                      const count = daySessions.length;

                      const attendedCount = daySessions.filter(x => x.attended === 1).length;
                      const pendingCount = daySessions.filter(x => x.attended === 0 && x.cancelled === 0 && x.noShow === 0 && x.isHoliday === 0).length;
                      const isCompleted = count > 0 && attendedCount === count;
                      const isOverdue = count > 0 && isPast && pendingCount > 0;
                      const isPendingUpcoming = count > 0 && !isPast && pendingCount > 0;

                      let cellBg = 'bg-white hover:bg-slate-50';
                      if (isToday) {
                        cellBg = 'bg-indigo-50/40 hover:bg-indigo-50/70 ring-1 ring-inset ring-indigo-300';
                      } else if (isCompleted) {
                        cellBg = 'bg-emerald-50/40 hover:bg-emerald-50/70';
                      } else if (isOverdue) {
                        cellBg = 'bg-rose-50/40 hover:bg-rose-50/70';
                      } else if (isPendingUpcoming) {
                        cellBg = 'bg-amber-50/40 hover:bg-amber-50/70';
                      } else if (!isCurrentMonth) {
                        cellBg = 'bg-slate-50/40 text-slate-400 hover:bg-slate-100/60';
                      }

                      return (
                        <div
                          key={dateStr}
                          onClick={() => handleSelectDate(dateStr)}
                          className={`min-h-26 p-2 flex flex-col justify-between transition-colors duration-75 cursor-pointer ${cellBg}`}
                        >
                          {/* Date Header Row */}
                          <div className="flex items-center justify-between mb-1">
                            {isToday ? (
                              <span className="w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center font-bold text-[11px] shadow-2xs">
                                {d.getDate()}
                              </span>
                            ) : (
                              <span className={`text-xs font-bold ${
                                isCompleted 
                                  ? 'text-emerald-800' 
                                  : isOverdue 
                                  ? 'text-rose-800' 
                                  : isCurrentMonth 
                                  ? 'text-slate-800' 
                                  : 'text-slate-400'
                              }`}>
                                {d.getDate()}
                              </span>
                            )}

                            {count > 0 ? (
                              <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-md border ${
                                isCompleted 
                                  ? 'bg-emerald-100 text-emerald-800 border-emerald-200' 
                                  : isOverdue 
                                  ? 'bg-rose-100 text-rose-800 border-rose-200' 
                                  : 'bg-slate-100 text-slate-600 border-slate-200'
                              }`}>
                                {isCompleted ? '✓ Completed' : isOverdue ? '! Overdue' : `${attendedCount}/${count} booked`}
                              </span>
                            ) : (
                              <span className="text-[9px] text-slate-300 font-medium">Off-day</span>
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
                                +{daySessions.length - 2} more session(s)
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
