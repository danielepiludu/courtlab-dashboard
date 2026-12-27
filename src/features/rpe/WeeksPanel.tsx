import { ChevronDown, Check, TriangleAlert, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { Num } from '@/components/ui/Num';
import { SectionTitle } from '@/components/ui/misc';
import { MONOTONY_LIMITS, monotonyZone, strainChange, type MonotonyZone, type WeekLoad } from '@/engine/load';
import { cx } from '@/lib/cx';
import { ZONE_COLOR } from './LoadChart';

const fmt = (v: number | null | undefined, d = 0) => (v == null ? '–' : v.toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d }));
const lim = (v: number) => String(v).replace('.', ',');

export const MONOTONY_INFO: Record<MonotonyZone, { label: string; color: string; Icon: typeof Check }> = {
  ok: { label: 'Varia bene', color: ZONE_COLOR.ok, Icon: Check },
  watch: { label: 'Attenzione', color: ZONE_COLOR.low, Icon: TriangleAlert },
  high: { label: 'Troppo uguale', color: ZONE_COLOR.high, Icon: ArrowUp },
};

/** "7–13 dic" */
export function weekLabel(monday: string) {
  const a = new Date(`${monday}T12:00:00Z`);
  const b = new Date(a.getTime() + 6 * 86_400_000);
  const m = (d: Date) => d.toLocaleDateString('it-IT', { month: 'short', timeZone: 'UTC' }).replace('.', '');
  return a.getUTCMonth() === b.getUTCMonth() ? `${a.getUTCDate()}–${b.getUTCDate()} ${m(b)}` : `${a.getUTCDate()} ${m(a)} – ${b.getUTCDate()} ${m(b)}`;
}

const DAYS = ['L', 'M', 'M', 'G', 'V', 'S', 'D'];

function DayBars({ days, max }: { days: (number | null)[]; max: number }) {
  return (
    <div className="flex h-9 items-end gap-[3px]" aria-hidden>
      {days.map((v, i) => (
        <div key={i} className="flex w-[11px] flex-col items-center gap-[2px]">
          <div className="flex h-[26px] w-full items-end">
            {v == null ? (
              <div className="h-[3px] w-full rounded-sm border border-dashed border-ink-faint/60" />
            ) : (
              <div className="w-full rounded-sm bg-[#3987e5]" style={{ height: v > 0 ? `${Math.max(12, (v / max) * 100)}%` : 2, opacity: v > 0 ? 1 : 0.25 }} />
            )}
          </div>
          <span className="text-[8px] font-semibold leading-none text-ink-faint">{DAYS[i]}</span>
        </div>
      ))}
    </div>
  );
}

export function MonotonyChip({ value, flat }: { value: number | null; flat?: boolean }) {
  const z = flat ? 'high' : monotonyZone(value);
  if (!z) return null;
  const { label, color, Icon } = MONOTONY_INFO[z];
  return (
    <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide" style={{ color, background: `color-mix(in srgb, ${color} 16%, transparent)` }}>
      <Icon size={11} strokeWidth={3} />
      {label}
    </span>
  );
}

/** Nota sotto la settimana: perché manca la monotonia, o lo strain rispetto alle settimane precedenti. */
export function note(w: WeekLoad, ch: number | null): string {
  if (w.missing > 0) return `${w.missing} ${w.missing === 1 ? 'giorno' : 'giorni'} con RPE mancante: monotonia non calcolabile`;
  if (w.flat) return 'Tutti i giorni uguali, senza riposo né scarico: monotonia al massimo';
  if (w.monotony == null) return w.complete ? '' : 'Pochi giorni per calcolare la monotonia';
  if (ch == null) return '';
  const pct = Math.round(ch * 100);
  return pct === 0 ? 'Strain uguale alle settimane precedenti' : `Strain ${pct > 0 ? '+' : '−'}${Math.abs(pct)}% rispetto alle settimane precedenti`;
}

/** Settimane (lun–dom): TL, monotonia e strain, dalla più recente. */
export function WeeksPanel({ weeks, team }: { weeks: WeekLoad[]; team?: boolean }) {
  const [all, setAll] = useState(false);
  const withData = weeks.map((w, i) => ({ w, i })).filter(({ w }) => w.sessions > 0);
  if (!withData.length) return null;
  const shown = withData.reverse().slice(0, all ? 26 : 4);
  const max = Math.max(1, ...shown.flatMap(({ w }) => w.days.map((v) => v ?? 0)));
  return (
    <>
      <SectionTitle>Settimane · monotonia e strain</SectionTitle>
      <div className="overflow-hidden rounded-2xl bg-surface">
        {shown.map(({ w, i }) => {
          const ch = strainChange(weeks, i);
          return (
            <div key={w.week} className="border-t border-white/[.05] px-3 py-2.5 first:border-t-0">
              <div className="flex items-center justify-between gap-2">
                <b className="text-[14px]">
                  {weekLabel(w.week)}
                  {!w.complete && <span className="ml-1.5 text-[11px] font-semibold text-ink-faint">in corso</span>}
                </b>
                <MonotonyChip value={w.monotony} flat={w.flat} />
              </div>
              <div className="mt-1.5 flex items-end gap-3">
                <DayBars days={w.days} max={max} />
                <div className="grid flex-1 grid-cols-3 gap-1 text-right">
                  <div>
                    <Num value={fmt(w.total)} className="text-[17px] leading-none" />
                    <div className="mt-0.5 text-[10px] font-bold uppercase tracking-wider text-ink-muted">TL sett.</div>
                  </div>
                  <div>
                    <Num
                      value={w.flat ? 'max' : fmt(w.monotony, 2)}
                      className="text-[17px] leading-none"
                      style={{ color: w.flat ? MONOTONY_INFO.high.color : monotonyZone(w.monotony) ? MONOTONY_INFO[monotonyZone(w.monotony)!].color : undefined }}
                    />
                    <div className="mt-0.5 text-[10px] font-bold uppercase tracking-wider text-ink-muted">Monotonia</div>
                  </div>
                  <div>
                    <Num value={fmt(w.strain)} className="text-[17px] leading-none" />
                    <div className="mt-0.5 text-[10px] font-bold uppercase tracking-wider text-ink-muted">Strain</div>
                  </div>
                </div>
              </div>
              {note(w, ch) && <p className="mt-1 text-right text-[11px] leading-snug text-ink-faint">{note(w, ch)}</p>}
            </div>
          );
        })}
      </div>
      {withData.length > 4 && (
        <button onClick={() => setAll((v) => !v)} className="mx-auto mt-2 flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold text-ink-muted active:scale-95">
          {all ? 'Meno settimane' : 'Tutte le settimane'} <ChevronDown size={15} className={cx('transition', all && 'rotate-180')} />
        </button>
      )}
      <details className="group mt-2 px-1 text-[12px] leading-relaxed text-ink-muted">
        <summary className="mx-auto flex h-9 w-fit cursor-pointer list-none items-center gap-1 rounded-full px-3 text-[13px] font-semibold [&::-webkit-details-marker]:hidden">
          Come si leggono? <ChevronDown size={14} className="transition group-open:rotate-180" />
        </summary>
        Settimana da lunedì a domenica; i giorni senza seduta sono riposo (TL 0).{team ? ' Per la squadra il TL del giorno è la media di chi ha risposto.' : ''} Monotonia = media del TL giornaliero ÷ deviazione
        standard: dice quanto i giorni si somigliano. Sotto {lim(MONOTONY_LIMITS.watch)} la settimana varia bene, da {lim(MONOTONY_LIMITS.watch)} a {lim(MONOTONY_LIMITS.high)} attenzione, sopra{' '}
        {lim(MONOTONY_LIMITS.high)} è troppo uguale (Foster). Strain = TL della settimana × monotonia: sale con settimane pesanti e uguali; il confronto è con la media delle 4 settimane
        finite precedenti. Il Work Load guarda il picco della singola seduta, la monotonia la settimana intera: si completano.
      </details>
    </>
  );
}
