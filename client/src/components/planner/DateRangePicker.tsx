import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { addDays, toIsoDate, todayIsoLocal } from '@/lib/week';

interface Props {
  start: string; // yyyy-mm-dd
  end: string;
  onChange: (start: string, end: string) => void;
}

const fmt = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

/**
 * One calendar to mark start and end. Past dates cannot be picked;
 * the end can be at most 7 days after the start (start + 6).
 */
export function DateRangePicker({ start, end, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [pickingEnd, setPickingEnd] = useState(false);
  const today = todayIsoLocal();
  const [month, setMonth] = useState(() => start.slice(0, 7)); // yyyy-mm
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const [y, m] = month.split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7; // Monday first
  const cells: Array<string | null> = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) =>
      toIsoDate(new Date(Date.UTC(y, m - 1, i + 1)))
    ),
  ];
  const maxEnd = toIsoDate(addDays(new Date(`${start}T00:00:00Z`), 6));
  const shiftMonth = (n: number) => {
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    const next = toIsoDate(d).slice(0, 7);
    if (next >= today.slice(0, 7)) setMonth(next);
  };

  const pick = (iso: string) => {
    if (iso < today) return;
    if (!pickingEnd) {
      onChange(iso, iso);
      setPickingEnd(true);
      return;
    }
    if (iso >= start && iso <= maxEnd) {
      onChange(start, iso);
      setPickingEnd(false);
      setOpen(false);
    } else {
      // Outside the 7-day window: start again from this date.
      onChange(iso, iso);
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setMonth(start.slice(0, 7));
          setPickingEnd(false);
          setOpen((v) => !v);
        }}
        className="flex h-11 items-center gap-2 rounded-full border border-line-strong bg-card px-4 text-sm font-medium text-ink focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
      >
        {fmt(start)} – {fmt(end)}
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Pick start and end dates"
          className="absolute left-0 z-30 mt-2.5 w-[min(300px,calc(100vw-3rem))] rounded-2xl border border-line bg-card p-4 shadow-soft"
        >
          <p className="mb-3 text-xs text-ink-mute">
            {pickingEnd
              ? 'Now pick the end date, up to 7 days.'
              : 'Pick the start date.'}
          </p>
          <div className="mb-3 flex items-center justify-between gap-3">
            <button
              type="button"
              aria-label="Previous month"
              disabled={month <= today.slice(0, 7)}
              onClick={() => shiftMonth(-1)}
              className="flex h-8 w-8 items-center justify-center rounded-full text-ink-soft hover:bg-canvas disabled:opacity-40"
            >
              ←
            </button>
            <p className="text-sm font-semibold text-ink">
              {first.toLocaleDateString(undefined, {
                month: 'long',
                year: 'numeric',
                timeZone: 'UTC',
              })}
            </p>
            <button
              type="button"
              aria-label="Next month"
              onClick={() => shiftMonth(1)}
              className="flex h-8 w-8 items-center justify-center rounded-full text-ink-soft hover:bg-canvas"
            >
              →
            </button>
          </div>
          <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-semibold uppercase text-ink-mute">
            {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => (
              <span key={d} className="py-1">{d}</span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1.5">
            {cells.map((iso, i) =>
              iso === null ? (
                <span key={`x-${i}`} />
              ) : (
                <button
                  key={iso}
                  type="button"
                  disabled={iso < today}
                  aria-label={iso}
                  aria-pressed={iso === start || iso === end}
                  onClick={() => pick(iso)}
                  className={cn(
                    'relative flex h-9 items-center justify-center text-sm',
                    iso < today && 'cursor-not-allowed text-ink-mute/40',
                    iso >= today && 'text-ink hover:bg-brand-50',
                    // Connected range bar, airline/booking style.
                    iso > start && iso < end && 'bg-brand-100 hover:bg-brand-100',
                    iso === start && end > start &&
                      'rounded-l-full bg-gradient-to-r from-ink from-50% to-brand-100 to-50% font-semibold text-canvas hover:bg-transparent',
                    iso === end && end > start &&
                      'rounded-r-full bg-gradient-to-r from-brand-100 from-50% to-ink to-50% font-semibold text-canvas hover:bg-transparent',
                    iso === start && iso === end &&
                      'rounded-full bg-ink font-semibold text-canvas hover:bg-ink',
                    pickingEnd && iso > maxEnd && iso >= today && 'text-ink-mute/50'
                  )}
                >
                  {Number(iso.slice(8))}
                </button>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}
