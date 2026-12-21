import { useState, useMemo } from 'react';
import type { DatabaseInvoice } from '@/types/database.types';
import { formatDateDDMMYYYY } from '@/utils/dateUtils';

type Invoice = DatabaseInvoice;

export const COLORS = [
  { bg: 'bg-indigo-100', ring: 'ring-indigo-200', text: 'text-indigo-700', border: 'border-indigo-200', dot: 'bg-indigo-500' },
  { bg: 'bg-emerald-100', ring: 'ring-emerald-200', text: 'text-emerald-700', border: 'border-emerald-200', dot: 'bg-emerald-500' },
  { bg: 'bg-amber-100', ring: 'ring-amber-200', text: 'text-amber-700', border: 'border-amber-200', dot: 'bg-amber-500' },
  { bg: 'bg-rose-100', ring: 'ring-rose-200', text: 'text-rose-700', border: 'border-rose-200', dot: 'bg-rose-500' },
  { bg: 'bg-blue-100', ring: 'ring-blue-200', text: 'text-blue-700', border: 'border-blue-200', dot: 'bg-blue-500' },
  { bg: 'bg-purple-100', ring: 'ring-purple-200', text: 'text-purple-700', border: 'border-purple-200', dot: 'bg-purple-500' },
];

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const TreatmentCalendar = ({ treatments }: { treatments: Invoice['treatments'] }) => {
  const { months, minDate, maxDate } = useMemo(() => {
    const validDates = treatments
      .flatMap(t => [new Date(t.startDate), new Date(t.endDate)])
      .filter(d => !isNaN(d.getTime()));

    if (validDates.length === 0) {
      return { months: [] as Date[], minDate: null as Date | null, maxDate: null as Date | null };
    }

    const min = new Date(Math.min(...validDates.map(d => d.getTime())));
    const max = new Date(Math.max(...validDates.map(d => d.getTime())));

    const list: Date[] = [];
    const current = new Date(min.getFullYear(), min.getMonth(), 1);
    const end = new Date(max.getFullYear(), max.getMonth(), 1);
    while (current <= end) {
      list.push(new Date(current));
      current.setMonth(current.getMonth() + 1);
    }

    return { months: list, minDate: min, maxDate: max };
  }, [treatments]);

  const [monthIndex, setMonthIndex] = useState(0);

  if (months.length === 0 || !minDate || !maxDate) {
    return (
      <div className="bg-slate-50/70 rounded-2xl border border-slate-200/70 p-6 text-center text-xs text-slate-500">
        No treatment schedule dates available.
      </div>
    );
  }

  const safeIndex = Math.min(monthIndex, months.length - 1);
  const activeMonth = months[safeIndex];
  const firstDayOfMonth = new Date(activeMonth.getFullYear(), activeMonth.getMonth(), 1).getDay();
  const daysInMonth = new Date(activeMonth.getFullYear(), activeMonth.getMonth() + 1, 0).getDate();

  const isDateInTreatment = (date: Date, treatment: Invoice['treatments'][number]) => {
    const start = new Date(treatment.startDate);
    start.setHours(0, 0, 0, 0);
    const end = new Date(treatment.endDate);
    end.setHours(23, 59, 59, 999);
    return date >= start && date <= end;
  };

  return (
    <div className="bg-slate-50/70 rounded-xl p-3.5 border border-slate-200/70 space-y-2.5">
      {/* Month Header + Navigation */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="font-bold text-slate-800 text-xs tracking-wide uppercase">
            {activeMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
          </div>
          <div className="text-[11px] text-slate-500 font-medium">
            {formatDateDDMMYYYY(minDate)} – {formatDateDDMMYYYY(maxDate)}
          </div>
        </div>

        {months.length > 1 && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMonthIndex(i => Math.max(0, i - 1))}
              disabled={safeIndex === 0}
              aria-label="Previous month"
              className="p-1.5 rounded-lg bg-white border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <span className="text-xs font-semibold text-slate-600 px-1.5 tabular-nums">
              {safeIndex + 1} / {months.length}
            </span>
            <button
              type="button"
              onClick={() => setMonthIndex(i => Math.min(months.length - 1, i + 1))}
              disabled={safeIndex === months.length - 1}
              aria-label="Next month"
              className="p-1.5 rounded-lg bg-white border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </div>
        )}
      </div>

      {/* Calendar Grid */}
      <div className="grid grid-cols-7 gap-1">
        {WEEKDAYS.map((d, i) => (
          <div key={`${d}-${i}`} className="text-center text-[10px] font-bold text-slate-400 uppercase py-0.5">
            {d}
          </div>
        ))}

        {Array.from({ length: firstDayOfMonth }).map((_, i) => (
          <div key={`empty-${i}`} />
        ))}

        {Array.from({ length: daysInMonth }).map((_, i) => {
          const day = i + 1;
          const date = new Date(activeMonth.getFullYear(), activeMonth.getMonth(), day);
          const activeTreatments = treatments
            .map((t, idx) => ({ ...t, color: COLORS[idx % COLORS.length] }))
            .filter(t => isDateInTreatment(date, t));

          const isActive = activeTreatments.length > 0;
          const singleColor = activeTreatments.length === 1 ? activeTreatments[0].color : null;

          return (
            <div
              key={day}
              title={activeTreatments.map(t => t.name).join(', ')}
              className={`h-8 rounded-lg flex flex-col items-center justify-center gap-0.5 transition-colors cursor-default ${
                singleColor
                  ? `${singleColor.bg} ${singleColor.text} ring-1 ${singleColor.ring}`
                  : isActive
                    ? 'bg-indigo-50/90 text-slate-900 ring-1 ring-indigo-200/80'
                    : 'bg-white/60 text-slate-500 hover:bg-white'
              }`}
            >
              <span className={`text-xs leading-none tabular-nums ${isActive ? 'font-bold' : 'font-medium'}`}>
                {day}
              </span>
              {isActive && (
                <div className="flex items-center gap-0.5 h-1.5">
                  {activeTreatments.slice(0, 4).map((t, idx) => (
                    <span key={idx} className={`w-1.5 h-1.5 rounded-full ${t.color.dot}`} aria-hidden="true" />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Color Legend */}
      <div className="pt-2 border-t border-slate-200/70 flex flex-wrap gap-x-4 gap-y-1.5">
        {treatments.map((t, idx) => {
          const color = COLORS[idx % COLORS.length];
          return (
            <div key={idx} className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600">
              <span className={`w-2 h-2 rounded-full shrink-0 ${color.dot}`} aria-hidden="true" />
              <span className="truncate max-w-[160px]">{t.name}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default TreatmentCalendar;
