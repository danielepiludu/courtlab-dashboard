import { useEffect, useState } from 'react';
import { BellRing, Dumbbell, MapPin, Send, X } from 'lucide-react';
import type { ScheduleEvent } from '@/db/types';
import { todayISO } from '@/lib/dates';
import { haptic } from '@/lib/haptics';
import { cx } from '@/lib/cx';
import { useUI } from '@/store/ui';
import { toast } from '@/store/feedback';
import { dismissReminder, dueReminders, sessionForEvent } from './scheduleRepo';

const dayShort = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric' });

/** Allenamenti tecnici finiti: "Manda RPE" crea (o apre) la seduta, dove si crea il link per il gruppo. */
export function RpeReminders({ events, readOnly }: { events: ScheduleEvent[] | undefined; readOnly?: boolean }) {
  const openRpeSession = useUI((s) => s.openRpeSession);
  // si aggiorna da solo quando finisce un allenamento
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  if (readOnly || !events) return null;
  const due = dueReminders(events, now);
  if (!due.length) return null;
  return (
    <div className="mb-3 space-y-2">
      {due.map((e) => (
        <div key={e.id} className="anim-pop flex items-center gap-3 rounded-2xl bg-brand/15 px-3 py-2.5 ring-1 ring-brand/40">
          <BellRing size={20} className="shrink-0 text-brand-text" />
          <div className="min-w-0 flex-1">
            <b className="block text-[15px] leading-tight">Manda l'RPE · {e.group}</b>
            <span className="block truncate text-[12px] text-ink-muted">
              Finito {e.date === todayISO() ? 'oggi' : dayShort(e.date)} alle {e.end}
              {e.venue ? ` · ${e.venue}` : ''}
            </span>
          </div>
          <button
            onClick={async () => {
              haptic.select();
              try {
                openRpeSession(await sessionForEvent(e));
              } catch (err) {
                console.error(err);
                toast('Seduta non creata', 'error');
              }
            }}
            className="flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-brand px-3 text-[14px] font-bold text-on-brand active:scale-95"
          >
            <Send size={16} /> Manda
          </button>
          <button onClick={() => (haptic.tap(), void dismissReminder(e))} aria-label="Già fatto" className="-mr-1 grid h-10 w-9 shrink-0 place-items-center rounded-xl text-ink-muted active:bg-white/5">
            <X size={18} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Impegno dall'orario (lista del giorno in Home). */
export function EventRow({ e }: { e: ScheduleEvent }) {
  return (
    <div className="card flex items-center gap-3 px-3 py-2.5">
      <span className="w-14 shrink-0 font-display text-[17px] font-bold leading-tight tabular">
        {e.start}
        <span className="block text-[12px] font-semibold text-ink-muted">{e.end}</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <b className="text-[15px]">{e.group}</b>
          <span className={cx('flex items-center gap-1 rounded px-1.5 text-[11px] font-bold', e.kind === 'palestra' ? 'bg-white/10 text-ink-muted' : 'bg-accent/15 text-accent-light')}>
            {e.kind === 'palestra' && <Dumbbell size={11} />}
            {e.kind === 'palestra' ? 'Palestra' : 'Tecnico'}
          </span>
          {e.rpe && <span className={cx('rounded px-1.5 text-[11px] font-bold', e.done ? 'bg-ok/15 text-ok' : 'bg-brand/20 text-brand-text')}>{e.done ? 'RPE ✓' : 'RPE'}</span>}
        </span>
        <span className="flex items-center gap-1 truncate text-[12px] text-ink-muted">
          {e.venue && (
            <>
              <MapPin size={11} className="shrink-0" />
              {e.venue} ·{' '}
            </>
          )}
          {e.detail}
        </span>
      </span>
    </div>
  );
}
