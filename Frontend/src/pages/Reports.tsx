import { useState, useEffect, useMemo } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip,
  ResponsiveContainer, LineChart, Line, PieChart, Pie, Cell, Legend,
  ComposedChart
} from 'recharts';
import {
  subDays, startOfMonth, endOfMonth, format, isValid,
  eachDayOfInterval, eachWeekOfInterval, eachMonthOfInterval, startOfWeek, endOfWeek
} from 'date-fns';
import {
  CheckCircleIcon,
  ExclamationCircleIcon,
  HeartIcon,
  UserGroupIcon,
  CalendarDaysIcon,
  ArrowTrendingUpIcon,
  BanknotesIcon,
  ArrowDownRightIcon,
  ArrowUpRightIcon,
  SparklesIcon
} from '@heroicons/react/24/outline';
import { useUI } from '@/context/UIContext';
import PageHeader from '@/components/layout/PageHeader';
import type { DatabaseInvoice } from '@/types/database.types';
import type { InventoryTransaction } from '@/types/inventory.types';
import { ipcRenderer } from '@/lib/ipc';

const PIE_COLORS = ['#6366f1', '#8b5cf6', '#0ea5e9', '#14b8a6', '#f59e0b', '#ec4899'];

type DatePreset = '7days' | '30days' | 'thisMonth' | 'lastMonth' | 'custom';

interface DayAggregate { date: string; revenue: number; expenses: number; patients: number; invoices: number; }

export default function Reports() {
  const { showToast } = useUI();
  const [invoices, setInvoices] = useState<DatabaseInvoice[]>([]);
  const [invTransactions, setInvTransactions] = useState<InventoryTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [preset, setPreset] = useState<DatePreset>('30days');
  const [startDate, setStartDate] = useState(subDays(new Date(), 30));
  const [endDate, setEndDate] = useState(new Date());

  // === Session analytics ===
  interface SessionDaily { date: string; attended: number; noShow: number; cancelled: number; pending: number; }
  interface SessionAnalytics {
    attended: number; noShow: number; cancelled: number; pending: number; totalBooked: number;
    attendanceRate: number; completionRate: number; noShowRate: number; cancellationRate: number;
    avgPainRelief: number; treatmentCompletionRate: number;
    completedTreatments: number; activeTreatments: number;
  }
  const [sessionDaily, setSessionDaily] = useState<SessionDaily[]>([]);
  const [sessionAnalytics, setSessionAnalytics] = useState<SessionAnalytics | null>(null);

  useEffect(() => {
    (async () => {
      try {
        setLoading(true);
        const [invRes, txnRes] = await Promise.all([
          ipcRenderer.invoke('load-invoices'),
          ipcRenderer.invoke('get-inventory-transactions', 5000),
        ]);
        if (invRes.success) setInvoices(invRes.invoices);
        if (txnRes.success) setInvTransactions(txnRes.transactions);
      } catch { showToast('error', 'Failed to load report data'); }
      finally { setLoading(false); }
    })();
  }, []);

  // Fetch session analytics whenever the date range changes. Kept separate
  // from the invoice/transaction load because (a) it depends on the same
  // startDate/endDate state which the user can mutate via presets, and (b)
  // session data tends to be larger so it would bloat the initial paint.
  useEffect(() => {
    (async () => {
      try {
        const res = await ipcRenderer.invoke(
          'get-session-analytics',
          format(startDate, 'yyyy-MM-dd'),
          format(endDate, 'yyyy-MM-dd')
        );
        if (res.success) {
          setSessionAnalytics(res.analytics.totals);
          setSessionDaily(res.analytics.daily);
        } else {
          setSessionAnalytics(null);
          setSessionDaily([]);
        }
      } catch {
        setSessionAnalytics(null);
        setSessionDaily([]);
      }
    })();
  }, [startDate, endDate]);

  const handlePreset = (p: DatePreset) => {
    setPreset(p);
    const now = new Date();
    switch (p) {
      case '7days': setStartDate(subDays(now, 7)); setEndDate(now); break;
      case '30days': setStartDate(subDays(now, 30)); setEndDate(now); break;
      case 'thisMonth': setStartDate(startOfMonth(now)); setEndDate(now); break;
      case 'lastMonth': {
        const lm = subDays(startOfMonth(now), 1);
        setStartDate(startOfMonth(lm)); setEndDate(endOfMonth(lm)); break;
      }
      case 'custom': return;
    }
  };

  const filteredInvoices = useMemo(() => invoices.filter(inv => {
    const d = new Date(inv.date);
    return isValid(d) && d >= startDate && d <= endDate;
  }), [invoices, startDate, endDate]);

  const filteredTxns = useMemo(() => invTransactions.filter(t => {
    const d = new Date(t.date);
    return isValid(d) && d >= startDate && d <= endDate;
  }), [invTransactions, startDate, endDate]);

  // Summary metrics
  const summary = useMemo(() => {
    const rev = filteredInvoices.reduce((s, i) => s + (Number(i.total) || 0), 0);
    const exp = filteredTxns.filter(t => t.type === 'PURCHASE').reduce((s, t) => s + (Number(t.totalAmount) || 0), 0);
    const saleRev = filteredTxns.filter(t => t.type === 'SALE').reduce((s, t) => s + (Number(t.totalAmount) || 0), 0);
    const totalRev = rev + saleRev;
    const patientSet = new Set(filteredInvoices.map(i => i.patient?.id || `${i.patient?.firstName} ${i.patient?.lastName}`));
    const count = filteredInvoices.length;
    return { revenue: totalRev, expenses: exp, profit: totalRev - exp, patients: patientSet.size, invoices: count, avgPerPatient: patientSet.size ? totalRev / patientSet.size : 0 };
  }, [filteredInvoices, filteredTxns]);

  // Daily aggregates
  const dailyData = useMemo(() => {
    const days = eachDayOfInterval({ start: startDate, end: endDate });
    const map = new Map<string, DayAggregate>();
    days.forEach(d => map.set(format(d, 'yyyy-MM-dd'), { date: format(d, 'MMM dd'), revenue: 0, expenses: 0, patients: 0, invoices: 0 }));
    filteredInvoices.forEach(inv => {
      const key = format(new Date(inv.date), 'yyyy-MM-dd');
      const entry = map.get(key);
      if (entry) {
        entry.revenue += Number(inv.total) || 0;
        entry.invoices += 1;
        entry.patients += 1;
      }
    });
    filteredTxns.forEach(t => {
      const key = format(new Date(t.date), 'yyyy-MM-dd');
      const entry = map.get(key);
      if (entry && t.type === 'PURCHASE') entry.expenses += Number(t.totalAmount) || 0;
    });
    return Array.from(map.values());
  }, [filteredInvoices, filteredTxns, startDate, endDate]);

  // Monthly aggregates
  const monthlyData = useMemo(() => {
    const months = eachMonthOfInterval({ start: startDate, end: endDate });
    const map = new Map<string, { date: string; revenue: number; expenses: number }>();
    months.forEach(m => map.set(format(m, 'yyyy-MM'), { date: format(m, 'MMM yyyy'), revenue: 0, expenses: 0 }));
    filteredInvoices.forEach(inv => {
      const key = format(new Date(inv.date), 'yyyy-MM');
      const entry = map.get(key);
      if (entry) entry.revenue += Number(inv.total) || 0;
    });
    filteredTxns.forEach(t => {
      const key = format(new Date(t.date), 'yyyy-MM');
      const entry = map.get(key);
      if (entry && t.type === 'PURCHASE') entry.expenses += Number(t.totalAmount) || 0;
    });
    return Array.from(map.values());
  }, [filteredInvoices, filteredTxns, startDate, endDate]);

  // Payment method breakdown
  const paymentData = useMemo(() => {
    const map = new Map<string, number>();
    filteredInvoices.forEach(inv => {
      const method = inv.paymentMethod || 'Cash';
      map.set(method, (map.get(method) || 0) + (Number(inv.total) || 0));
    });
    return Array.from(map.entries()).map(([name, value]) => ({ name, value }));
  }, [filteredInvoices]);

  // Patient visit trends (weekly)
  const visitData = useMemo(() => {
    const weeks = eachWeekOfInterval({ start: startDate, end: endDate });
    const map = new Map<string, number>();
    weeks.forEach(w => map.set(format(w, 'yyyy-ww'), 0));
    const patientVisits = new Set<string>();
    filteredInvoices.forEach(inv => {
      const key = format(new Date(inv.date), 'yyyy-ww');
      const pid = inv.patient?.id || `${inv.patient?.firstName} ${inv.patient?.lastName}`;
      patientVisits.add(`${key}|${pid}`);
    });
    patientVisits.forEach(v => {
      const [week] = v.split('|');
      map.set(week, (map.get(week) || 0) + 1);
    });
    return weeks.map(w => ({ date: format(w, 'MMM dd'), visits: map.get(format(w, 'yyyy-ww')) || 0 }));
  }, [filteredInvoices, startDate, endDate]);

  // Weekly summary table — single-pass bucketing instead of O(n*m) nested filter
  const weeklySummary = useMemo(() => {
    const weeks = eachWeekOfInterval({ start: startDate, end: endDate });
    const weekKeys = weeks.map(w => format(startOfWeek(w, { weekStartsOn: 1 }), 'yyyy-ww'));
    const buckets: { revenue: number; expenses: number; patients: Set<string>; count: number }[] = weeks.map(() => ({ revenue: 0, expenses: 0, patients: new Set(), count: 0 }));

    const getWeekIdx = (d: Date) => {
      const key = format(startOfWeek(d, { weekStartsOn: 1 }), 'yyyy-ww');
      return weekKeys.indexOf(key);
    };

    for (const inv of filteredInvoices) {
      const d = new Date(inv.date);
      if (!isValid(d)) continue;
      const idx = getWeekIdx(d);
      if (idx < 0) continue;
      buckets[idx].revenue += Number(inv.total) || 0;
      buckets[idx].count += 1;
      buckets[idx].patients.add(`${inv.patient?.id || ''}|${inv.patient?.firstName}|${inv.patient?.lastName}`);
    }

    for (const t of filteredTxns) {
      const d = new Date(t.date);
      if (!isValid(d)) continue;
      const idx = getWeekIdx(d);
      if (idx < 0) continue;
      if (t.type === 'SALE') buckets[idx].revenue += Number(t.totalAmount) || 0;
      if (t.type === 'PURCHASE') buckets[idx].expenses += Number(t.totalAmount) || 0;
    }

    return weeks.map((w, i) => {
      const b = buckets[i];
      const ws = startOfWeek(w, { weekStartsOn: 1 });
      const we = endOfWeek(w, { weekStartsOn: 1 });
      return { week: `${format(ws, 'MMM dd')} - ${format(we, 'MMM dd')}`, revenue: b.revenue, expenses: b.expenses, profit: b.revenue - b.expenses, patients: b.patients.size, invoices: b.count };
    });
  }, [filteredInvoices, filteredTxns, startDate, endDate]);

  // Treatment frequency (by count, not revenue)
  const treatmentFrequency = useMemo(() => {
    const map = new Map<string, number>();
    filteredInvoices.forEach(inv => {
      inv.treatments.forEach(t => {
        map.set(t.name, (map.get(t.name) || 0) + 1);
      });
    });
    return Array.from(map.entries()).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 10);
  }, [filteredInvoices]);

  // Patient demographics
  const ageGroups = useMemo(() => {
    const groups = { '0-18': 0, '19-35': 0, '36-50': 0, '51-65': 0, '66+': 0 };
    const genderMap = new Map<string, number>();
    const seen = new Set<number | string>();
    filteredInvoices.forEach(inv => {
      const pid = inv.patient?.id || `${inv.patient?.firstName} ${inv.patient?.lastName}`;
      if (seen.has(pid)) return;
      seen.add(pid);
      const age = inv.patient?.age || 0;
      if (age <= 18) groups['0-18']++;
      else if (age <= 35) groups['19-35']++;
      else if (age <= 50) groups['36-50']++;
      else if (age <= 65) groups['51-65']++;
      else groups['66+']++;
      const gender = inv.patient?.gender || 'Unknown';
      genderMap.set(gender, (genderMap.get(gender) || 0) + 1);
    });
    return {
      age: Object.entries(groups).map(([name, value]) => ({ name, value })),
      gender: Array.from(genderMap.entries()).map(([name, value]) => ({ name, value })),
    };
  }, [filteredInvoices]);

  // Revenue by day of week
  const dayOfWeekData = useMemo(() => {
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const map = new Map<string, number>();
    days.forEach(d => map.set(d, 0));
    filteredInvoices.forEach(inv => {
      const d = new Date(inv.date);
      if (isValid(d)) {
        const day = days[d.getDay()];
        map.set(day, (map.get(day) || 0) + (Number(inv.total) || 0));
      }
    });
    return days.map(name => ({ name, revenue: map.get(name) || 0 }));
  }, [filteredInvoices]);

  // CSV export
  const exportCSV = () => {
    const headers = ['Week', 'Revenue', 'Expenses', 'Profit', 'Patients', 'Invoices'];
    const rows = weeklySummary.map(w => [w.week, w.revenue.toFixed(2), w.expenses.toFixed(2), w.profit.toFixed(2), String(w.patients), String(w.invoices)]);

    // Append a session-analytics summary block at the bottom so the
    // exported CSV is self-contained for non-finance stakeholders too.
    if (sessionAnalytics) {
      rows.push([] as any);
      rows.push(['Session Analytics', '', '', '', '', ''] as any);
      rows.push(['Attended', String(sessionAnalytics.attended), '', '', '', ''] as any);
      rows.push(['No-shows', String(sessionAnalytics.noShow), '', '', '', ''] as any);
      rows.push(['Cancelled', String(sessionAnalytics.cancelled), '', '', '', ''] as any);
      rows.push(['Pending', String(sessionAnalytics.pending), '', '', '', ''] as any);
      rows.push(['Attendance Rate %', String(sessionAnalytics.attendanceRate), '', '', '', ''] as any);
      rows.push(['Completion Rate %', String(sessionAnalytics.completionRate), '', '', '', ''] as any);
      rows.push(['No-show Rate %', String(sessionAnalytics.noShowRate), '', '', '', ''] as any);
      rows.push(['Avg Pain Relief', String(sessionAnalytics.avgPainRelief), '', '', '', ''] as any);
      rows.push(['Treatments Completed', `${sessionAnalytics.completedTreatments}/${sessionAnalytics.activeTreatments}`, '', '', '', ''] as any);
    }

    const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `report_${format(startDate, 'yyyy-MM-dd')}_to_${format(endDate, 'yyyy-MM-dd')}.csv`; a.click();
    URL.revokeObjectURL(url);
    showToast('success', 'Report exported to CSV');
  };

  if (loading) {
    return <div className="min-h-screen bg-slate-50/50 px-6 pb-6 flex items-center justify-center"><div className="animate-spin rounded-full h-10 w-10 border-b-2 border-teal-600" /></div>;
  }

  return (
    <div className="min-h-screen bg-slate-50/50 px-6 pb-6">
      <div className="max-w-7xl mx-auto space-y-6">
        <PageHeader breadcrumb="Management" title="Reports & Analytics" icon={<div className="p-2 bg-teal-100 text-teal-700 rounded-lg"><svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" /></svg></div>} />

        {/* Date Filter */}
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex bg-slate-100 p-1 rounded-xl">
            {(['7days', '30days', 'thisMonth', 'lastMonth'] as DatePreset[]).map(p => (
              <button key={p} onClick={() => handlePreset(p)} className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all ${preset === p ? 'bg-white text-teal-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
                {p === '7days' ? '7 Days' : p === '30days' ? '30 Days' : p === 'thisMonth' ? 'This Month' : 'Last Month'}
              </button>
            ))}
            <button onClick={() => setPreset('custom')} className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all ${preset === 'custom' ? 'bg-white text-teal-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>Custom</button>
          </div>
          <div className="flex items-center gap-3 bg-slate-50 p-1.5 rounded-xl border border-slate-200/60 shadow-inner">
            <div className="relative flex items-center">
              <input type="date" value={format(startDate, 'yyyy-MM-dd')} onChange={e => { setPreset('custom'); setStartDate(new Date(e.target.value)); }} className="pl-4 pr-10 py-2 bg-white border border-slate-200 rounded-lg text-sm font-medium text-slate-700 focus:ring-2 focus:ring-teal-500/50 focus:border-teal-500 transition-shadow appearance-none cursor-pointer outline-none hover:border-slate-300 shadow-sm [&::-webkit-calendar-picker-indicator]:opacity-0 [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:right-0 [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:cursor-pointer" />
              <svg className="w-5 h-5 text-slate-400 absolute right-3 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
            </div>
            <span className="text-slate-400 font-medium text-sm">to</span>
            <div className="relative flex items-center">
              <input type="date" value={format(endDate, 'yyyy-MM-dd')} onChange={e => { setPreset('custom'); setEndDate(new Date(e.target.value)); }} className="pl-4 pr-10 py-2 bg-white border border-slate-200 rounded-lg text-sm font-medium text-slate-700 focus:ring-2 focus:ring-teal-500/50 focus:border-teal-500 transition-shadow appearance-none cursor-pointer outline-none hover:border-slate-300 shadow-sm [&::-webkit-calendar-picker-indicator]:opacity-0 [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:right-0 [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:cursor-pointer" />
              <svg className="w-5 h-5 text-slate-400 absolute right-3 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
            </div>
          </div>
          <button onClick={exportCSV} className="px-4 py-2 text-sm font-medium text-white bg-teal-600 rounded-lg hover:bg-teal-700 transition-colors flex items-center gap-2"><svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" /></svg>Export CSV</button>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
          {[
            { label: 'Total Revenue', value: `₹${summary.revenue.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, color: 'text-emerald-700', bg: 'bg-emerald-50 text-emerald-600 border-emerald-100', icon: BanknotesIcon },
            { label: 'Total Expenses', value: `₹${summary.expenses.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, color: 'text-rose-700', bg: 'bg-rose-50 text-rose-600 border-rose-100', icon: ArrowDownRightIcon },
            { label: 'Net Profit', value: `₹${summary.profit.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, color: summary.profit >= 0 ? 'text-indigo-700' : 'text-rose-700', bg: summary.profit >= 0 ? 'bg-indigo-50 text-indigo-600 border-indigo-100' : 'bg-rose-50 text-rose-600 border-rose-100', icon: ArrowUpRightIcon },
            { label: 'Total Patients', value: String(summary.patients), color: 'text-slate-800', bg: 'bg-slate-50 text-slate-600 border-slate-200/80', icon: UserGroupIcon },
            { label: 'Avg / Patient', value: `₹${summary.avgPerPatient.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, color: 'text-teal-700', bg: 'bg-teal-50 text-teal-600 border-teal-100', icon: SparklesIcon },
          ].map(c => {
            const Icon = c.icon;
            return (
              <div key={c.label} className="bg-white rounded-3xl shadow-sm border border-slate-200/90 p-5 flex flex-col justify-between space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">{c.label}</p>
                  <div className={`w-8 h-8 rounded-xl ${c.bg} border flex items-center justify-center`}>
                    <Icon className="w-4 h-4" />
                  </div>
                </div>
                <p className={`text-2xl font-extrabold ${c.color}`}>{c.value}</p>
              </div>
            );
          })}
        </div>

        {/* Charts Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

          {/* Daily Revenue */}
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
            <h3 className="text-sm font-semibold text-slate-800 mb-4">Daily Revenue</h3>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dailyData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorRev" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#6366f1" stopOpacity={0.9}/>
                      <stop offset="95%" stopColor="#818cf8" stopOpacity={0.4}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#f1f5f9" />
                  <XAxis dataKey="date" tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 500 }} axisLine={false} tickLine={false} dy={10} />
                  <YAxis tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 500 }} tickFormatter={v => `₹${v}`} axisLine={false} tickLine={false} dx={-10} />
                  <RechartsTooltip cursor={{ fill: '#f8fafc' }} contentStyle={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.05)', fontWeight: 500, color: '#334155' }} formatter={(v: any) => [`₹${Number(v).toLocaleString()}`, 'Revenue']} />
                  <Bar dataKey="revenue" fill="url(#colorRev)" radius={[6, 6, 0, 0]} maxBarSize={32} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Payment Method Breakdown */}
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
            <h3 className="text-sm font-semibold text-slate-800 mb-4">Payment Method Breakdown</h3>
            <div className="h-64 flex items-center">
              {paymentData.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={paymentData} cx="50%" cy="50%" innerRadius={55} outerRadius={85} paddingAngle={4} dataKey="value" stroke="none">
                      {paymentData.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                    </Pie>
                    <RechartsTooltip contentStyle={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.05)', fontWeight: 500 }} formatter={(v: any) => `₹${Number(v).toLocaleString()}`} />
                    <Legend iconType="circle" wrapperStyle={{ fontSize: '12px', fontWeight: 500, color: '#64748b' }} />
                  </PieChart>
                </ResponsiveContainer>
              ) : <p className="text-slate-400 text-center w-full">No payment data</p>}
            </div>
          </div>

          {/* Monthly Revenue vs Expenses */}
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
            <h3 className="text-sm font-semibold text-slate-800 mb-4">Monthly Revenue vs Expenses</h3>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={monthlyData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorMonthlyRev" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.9}/>
                      <stop offset="95%" stopColor="#34d399" stopOpacity={0.4}/>
                    </linearGradient>
                    <linearGradient id="colorMonthlyExp" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#f43f5e" stopOpacity={0.9}/>
                      <stop offset="95%" stopColor="#fb7185" stopOpacity={0.4}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#f1f5f9" />
                  <XAxis dataKey="date" tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 500 }} axisLine={false} tickLine={false} dy={10} />
                  <YAxis tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 500 }} tickFormatter={v => `₹${v}`} axisLine={false} tickLine={false} dx={-10} />
                  <RechartsTooltip cursor={{ fill: '#f8fafc' }} contentStyle={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.05)', fontWeight: 500 }} />
                  <Bar dataKey="revenue" fill="url(#colorMonthlyRev)" radius={[6, 6, 0, 0]} name="Revenue" maxBarSize={40} />
                  <Bar dataKey="expenses" fill="url(#colorMonthlyExp)" radius={[6, 6, 0, 0]} name="Expenses" maxBarSize={40} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Patient Visit Trends */}
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
            <h3 className="text-sm font-semibold text-slate-800 mb-4">Patient Visit Trends</h3>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={visitData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorVisits" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0ea5e9" stopOpacity={0.3}/>
                      <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#f1f5f9" />
                  <XAxis dataKey="date" tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 500 }} axisLine={false} tickLine={false} dy={10} />
                  <YAxis tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 500 }} allowDecimals={false} axisLine={false} tickLine={false} dx={-10} />
                  <RechartsTooltip cursor={{ fill: '#f8fafc', strokeWidth: 2, strokeDasharray: '4 4' }} contentStyle={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.05)', fontWeight: 500 }} />
                  <Line type="monotone" dataKey="visits" stroke="#0ea5e9" strokeWidth={3} dot={{ r: 4, strokeWidth: 2, fill: '#fff' }} activeDot={{ r: 6, strokeWidth: 0, fill: '#0ea5e9' }} name="Visits" />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Second Charts Row */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          {/* Treatment Frequency */}
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
            <h3 className="text-sm font-semibold text-slate-800 mb-4">Top Treatments by Frequency</h3>
            <div className="h-64">
              {treatmentFrequency.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart layout="vertical" data={treatmentFrequency} margin={{ top: 0, right: 20, left: 20, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorFreq" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.9}/>
                        <stop offset="95%" stopColor="#a78bfa" stopOpacity={0.7}/>
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="4 4" horizontal={true} vertical={false} stroke="#f1f5f9" />
                    <XAxis type="number" tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 500 }} allowDecimals={false} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="name" tick={{ fill: '#64748b', fontSize: 11, fontWeight: 500 }} width={120} axisLine={false} tickLine={false} />
                    <RechartsTooltip cursor={{ fill: '#f8fafc' }} contentStyle={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.05)', fontWeight: 500 }} formatter={(v: any) => [v, 'Prescriptions']} />
                    <Bar dataKey="count" fill="url(#colorFreq)" radius={[0, 6, 6, 0]} maxBarSize={20} />
                  </BarChart>
                </ResponsiveContainer>
              ) : <p className="text-slate-400 text-center mt-20">No treatment data</p>}
            </div>
          </div>

          {/* Patient Age Groups */}
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
            <h3 className="text-sm font-semibold text-slate-800 mb-4">Patient Age Groups</h3>
            <div className="h-64">
              {ageGroups.age.some(a => a.value > 0) ? (
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={ageGroups.age} cx="50%" cy="50%" innerRadius={40} outerRadius={85} paddingAngle={3} dataKey="value" nameKey="name" stroke="none" labelLine={false} label={(props: any) => (props.percent && props.percent > 0.05) ? `${props.name}` : ''}>
                      {ageGroups.age.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                    </Pie>
                    <RechartsTooltip contentStyle={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.05)', fontWeight: 500 }} />
                  </PieChart>
                </ResponsiveContainer>
              ) : <p className="text-slate-400 text-center mt-20">No patient data</p>}
            </div>
          </div>

          {/* Day of Week */}
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
            <h3 className="text-sm font-semibold text-slate-800 mb-4">Revenue by Day of Week</h3>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dayOfWeekData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorDow" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.9}/>
                      <stop offset="95%" stopColor="#fbbf24" stopOpacity={0.4}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#f1f5f9" />
                  <XAxis dataKey="name" tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 500 }} axisLine={false} tickLine={false} dy={10} />
                  <YAxis tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 500 }} tickFormatter={v => `₹${v}`} axisLine={false} tickLine={false} dx={-10} />
                  <RechartsTooltip cursor={{ fill: '#f8fafc' }} contentStyle={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.05)', fontWeight: 500 }} formatter={(v: any) => [`₹${Number(v).toLocaleString()}`, 'Revenue']} />
                  <Bar dataKey="revenue" fill="url(#colorDow)" radius={[6, 6, 0, 0]} maxBarSize={32} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Session Analytics Hub */}
        {sessionAnalytics && (
          <div className="space-y-5 pt-2">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-600 shadow-2xs">
                  <SparklesIcon className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                    Session & Clinical Intelligence
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-teal-50 text-teal-700 border border-teal-100">
                      Live Clinical Data
                    </span>
                  </h2>
                  <p className="text-xs text-slate-500">
                    {sessionAnalytics.totalBooked} total session appointments across {sessionAnalytics.activeTreatments} active treatment plans
                  </p>
                </div>
              </div>
            </div>

            {/* Core Clinical KPI Cards (4 Executive Cards) */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {/* Card 1: Attendance Rate */}
              <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm flex flex-col justify-between space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Attendance Rate</span>
                  <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                    <CheckCircleIcon className="w-4 h-4" />
                  </div>
                </div>
                <div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-3xl font-extrabold text-slate-900">{sessionAnalytics.attendanceRate}%</span>
                    <span className="text-xs font-semibold text-emerald-600">
                      {sessionAnalytics.attended} / {sessionAnalytics.totalBooked || 0} Attended
                    </span>
                  </div>
                  {/* Visual Segmented Bar */}
                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden flex mt-3 gap-0.5">
                    <div 
                      className="bg-emerald-500 transition-all" 
                      style={{ width: `${sessionAnalytics.totalBooked > 0 ? (sessionAnalytics.attended / sessionAnalytics.totalBooked) * 100 : 0}%` }}
                      title={`Attended: ${sessionAnalytics.attended}`}
                    />
                    <div 
                      className="bg-amber-400 transition-all" 
                      style={{ width: `${sessionAnalytics.totalBooked > 0 ? (sessionAnalytics.pending / sessionAnalytics.totalBooked) * 100 : 0}%` }}
                      title={`Pending: ${sessionAnalytics.pending}`}
                    />
                    <div 
                      className="bg-orange-500 transition-all" 
                      style={{ width: `${sessionAnalytics.totalBooked > 0 ? (sessionAnalytics.noShow / sessionAnalytics.totalBooked) * 100 : 0}%` }}
                      title={`No-show: ${sessionAnalytics.noShow}`}
                    />
                    <div 
                      className="bg-rose-500 transition-all" 
                      style={{ width: `${sessionAnalytics.totalBooked > 0 ? (sessionAnalytics.cancelled / sessionAnalytics.totalBooked) * 100 : 0}%` }}
                      title={`Cancelled: ${sessionAnalytics.cancelled}`}
                    />
                  </div>
                </div>
                {/* Breakdown Mini Pills */}
                <div className="grid grid-cols-2 gap-1.5 pt-1 text-[11px] font-medium border-t border-slate-100">
                  <span className="text-emerald-700 bg-emerald-50/70 px-2 py-0.5 rounded-lg flex items-center justify-between">
                    <span>🟢 Attended</span>
                    <span className="font-bold">{sessionAnalytics.attended}</span>
                  </span>
                  <span className="text-amber-700 bg-amber-50/70 px-2 py-0.5 rounded-lg flex items-center justify-between">
                    <span>🟡 Pending</span>
                    <span className="font-bold">{sessionAnalytics.pending}</span>
                  </span>
                </div>
              </div>

              {/* Card 2: Average Pain Relief (VAS) */}
              <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm flex flex-col justify-between space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Clinical Efficacy</span>
                  <div className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                    <HeartIcon className="w-4 h-4" />
                  </div>
                </div>
                <div>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-3xl font-extrabold text-indigo-600">{sessionAnalytics.avgPainRelief.toFixed(1)}</span>
                    <span className="text-sm font-bold text-slate-400">/ 10 VAS</span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">Average patient pain reduction</p>
                </div>
                <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                  <span className="text-slate-500">Treatment Impact</span>
                  <span className="font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-lg">
                    {sessionAnalytics.avgPainRelief >= 3 ? 'High Relief' : sessionAnalytics.avgPainRelief > 0 ? 'Moderate Relief' : 'Baseline'}
                  </span>
                </div>
              </div>

              {/* Card 3: Treatment Package Completion */}
              <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm flex flex-col justify-between space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Plan Completion</span>
                  <div className="w-8 h-8 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center">
                    <ArrowTrendingUpIcon className="w-4 h-4" />
                  </div>
                </div>
                <div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-3xl font-extrabold text-slate-900">
                      {sessionAnalytics.treatmentCompletionRate}%
                    </span>
                    <span className="text-xs font-semibold text-slate-500">
                      {sessionAnalytics.completedTreatments} / {sessionAnalytics.activeTreatments} Completed
                    </span>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden mt-3">
                    <div 
                      className="bg-teal-500 h-full rounded-full transition-all"
                      style={{ width: `${Math.min(100, sessionAnalytics.treatmentCompletionRate)}%` }}
                    />
                  </div>
                </div>
                <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                  <span className="text-slate-500">Active Care Plans</span>
                  <span className="font-bold text-slate-800">{sessionAnalytics.activeTreatments} Patients</span>
                </div>
              </div>

              {/* Card 4: Retention & No-Show Benchmark */}
              <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm flex flex-col justify-between space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">No-Show & Drop-off</span>
                  <div className="w-8 h-8 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center">
                    <ExclamationCircleIcon className="w-4 h-4" />
                  </div>
                </div>
                <div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-3xl font-extrabold text-orange-600">{sessionAnalytics.noShowRate}%</span>
                    <span className="text-xs font-semibold text-slate-500">No-show Rate</span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    {sessionAnalytics.noShow} missed appointments
                  </p>
                </div>
                <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                  <span className="text-slate-500">Cancellation Rate</span>
                  <span className="font-bold text-rose-600 bg-rose-50 px-2 py-0.5 rounded-lg">
                    {sessionAnalytics.cancellationRate}% ({sessionAnalytics.cancelled})
                  </span>
                </div>
              </div>
            </div>

            {/* Daily Session Activity Chart Card */}
            <div className="bg-white rounded-3xl shadow-sm border border-slate-200 p-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-slate-100 mb-4 gap-2">
                <div>
                  <h3 className="text-base font-bold text-slate-900">Daily Session Breakdown</h3>
                  <p className="text-xs text-slate-500">Attended, no-show, cancelled, and pending sessions by date</p>
                </div>
                <div className="flex items-center gap-3 text-xs font-semibold text-slate-600 flex-wrap">
                  <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> Attended</span>
                  <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-amber-400" /> Pending</span>
                  <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-orange-500" /> No-show</span>
                  <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> Cancelled</span>
                </div>
              </div>

              <div className="h-72">
                {sessionDaily.length > 0 && sessionDaily.some(d => (d.attended + d.noShow + d.cancelled + d.pending) > 0) ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={sessionDaily} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#f1f5f9" />
                      <XAxis
                        dataKey="date"
                        tickFormatter={(v: string) => format(new Date(v), 'MMM dd')}
                        tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 500 }}
                        axisLine={false}
                        tickLine={false}
                        dy={10}
                      />
                      <YAxis allowDecimals={false} tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 500 }} axisLine={false} tickLine={false} dx={-10} />
                      <RechartsTooltip
                        cursor={{ fill: '#f8fafc' }}
                        contentStyle={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.05)', fontWeight: 500 }}
                        labelFormatter={(v: any) => format(new Date(v), 'MMM dd, yyyy')}
                      />
                      <Bar dataKey="attended" stackId="a" fill="#10b981" name="Attended" radius={[0, 0, 0, 0]} maxBarSize={28} />
                      <Bar dataKey="pending" stackId="a" fill="#fbbf24" name="Pending" radius={[0, 0, 0, 0]} maxBarSize={28} />
                      <Bar dataKey="noShow" stackId="a" fill="#f97316" name="No-show" radius={[0, 0, 0, 0]} maxBarSize={28} />
                      <Bar dataKey="cancelled" stackId="a" fill="#f43f5e" name="Cancelled" radius={[4, 4, 0, 0]} maxBarSize={28} />
                    </ComposedChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="flex flex-col items-center justify-center h-full text-center p-6">
                    <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mb-3">
                      <CalendarDaysIcon className="w-6 h-6" />
                    </div>
                    <p className="text-sm font-bold text-slate-700">No Session Activity</p>
                    <p className="text-xs text-slate-400 max-w-xs mt-1">
                      No treatment sessions or attendance records were scheduled in this date range.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Weekly Summary Table */}
        <div className="bg-white rounded-3xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
            <div>
              <h3 className="font-bold text-slate-800 text-base">Weekly Financial & Patient Summary</h3>
              <p className="text-xs text-slate-500">Breakdown of clinic revenue, operational expenses, and patient visits</p>
            </div>
            <span className="text-xs font-semibold px-3 py-1 bg-slate-100 text-slate-600 rounded-full">
              {weeklySummary.length} Weeks
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/80 text-[11px] font-extrabold text-slate-500 uppercase tracking-wider">
                  <th className="px-6 py-3.5">Week Range</th>
                  <th className="px-6 py-3.5">Revenue</th>
                  <th className="px-6 py-3.5">Expenses</th>
                  <th className="px-6 py-3.5">Net Profit</th>
                  <th className="px-6 py-3.5 text-center">Patients</th>
                  <th className="px-6 py-3.5 text-center">Invoices</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {weeklySummary.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-12 text-slate-400 text-sm">
                      No data recorded for the selected period
                    </td>
                  </tr>
                ) : (
                  weeklySummary.map(w => (
                    <tr key={w.week} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-6 py-4 text-sm font-bold text-slate-800">{w.week}</td>
                      <td className="px-6 py-4 text-sm font-bold text-emerald-600">
                        ₹{w.revenue.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                      </td>
                      <td className="px-6 py-4 text-sm font-medium text-rose-600">
                        ₹{w.expenses.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                      </td>
                      <td className="px-6 py-4 text-sm font-bold">
                        <span className={`px-2.5 py-1 rounded-xl text-xs font-bold ${
                          w.profit >= 0 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/60' : 'bg-rose-50 text-rose-700 border border-rose-200/60'
                        }`}>
                          {w.profit >= 0 ? '+' : ''}₹{w.profit.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-sm text-slate-700 text-center font-medium">{w.patients}</td>
                      <td className="px-6 py-4 text-sm text-slate-700 text-center font-medium">{w.invoices}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
