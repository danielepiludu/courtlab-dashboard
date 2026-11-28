import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Timer } from 'lucide-react';
import { Sheet } from '@/components/ui/Sheet';
import { Button } from '@/components/ui/Button';
import { db } from '@/db/db';
import { setMinutes } from '@/db/rpeRepo';
import { surnameFirst, type Player, type RpeEntry, type TrainingSession } from '@/db/types';
import { entryTL } from '@/engine/load';
import { fmtLong } from '@/lib/dates';
import { haptic } from '@/lib/haptics';
import { cx } from '@/lib/cx';
import { confirmDialog, toast } from '@/store/feedback';
import { rpeColor } from './SessionSheet';

const parseMin = (t: string) => (t.trim() === '' ? null : Math.min(300, Math.max(0, Math.round(Number(t)))));

/** Campo minuti: salva all'uscita, «Avanti» della tastiera passa all'atleta dopo. */
function MinInput({ value, placeholder, onCommit, onNext, inputRef, label }: { value: number | null; placeholder: number; onCommit: (v: number | null) => void; onNext: () => void; inputRef: (el: HTMLInputElement | null) => void; label: string }) {
  const [text, setText] = useState(value == null ? '' : String(value));
  const saved = useRef(text);
  useEffect(() => {
    const t = value == null ? '' : String(value);
    saved.current = t;
    setText(t);
  }, [value]);
  const commit = () => {
    if (saved.current === text) return;
    saved.current = text;
    onCommit(parseMin(text));
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => () => commitRef.current(), []);
  return (
    <input
      ref={inputRef}
      className="input h-12 w-[84px] text-center text-[18px] font-semibold tabular placeholder:text-[15px] placeholder:font-normal placeholder:text-ink-faint"
      inputMode="numeric"
      enterKeyHint="next"
      placeholder={`${placeholder}′`}
      value={text}
      aria-label={`Minuti giocati da ${label}`}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setText(e.target.value.replace(/\D/g, '').slice(0, 3))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          onNext();
        }
      }}
    />
  );
}

/**
 * Minuti giocati da ogni atleta in una partita (o seduta): il TL diventa RPE × minuti del singolo.
 * Se la partita è stata monitorata in Courtlab, i minuti si possono prendere dal resoconto.
 */
export function MinutesSheet({ session, players, entries, open, onClose }: { session: TrainingSession; players: Player[]; entries: Map<number, RpeEntry>; open: boolean; onClose: () => void }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  // partita monitorata nello stesso giorno (resoconto con i minuti esatti)
  const monitored = useLiveQuery(async () => {
    if (!open) return null;
    const games = await db.games.where('teamId').equals(session.teamId).filter((g) => g.date === session.date && g.status === 'finished').toArray();
    for (const g of games) {
      const report = await db.reports.get(g.id!);
      if (report) return { game: g, report };
    }
    return null;
  }, [open, session.teamId, session.date]);

  const fromReport = async () => {
    if (!monitored) return;
    const live = monitored.report.live;
    const ids = players.filter((p) => live.players[p.id!]);
    const already = ids.filter((p) => entries.get(p.id!)?.minutes != null).length;
    if (already) {
      const ok = await confirmDialog({ title: 'Sostituire i minuti?', message: `I minuti già inseriti per ${already} atleti verranno sostituiti con quelli della partita monitorata.`, confirmLabel: 'Sostituisci' });
      if (!ok) return;
    }
    for (const p of ids) await setMinutes(session, p.id!, Math.round((live.players[p.id!].playedMs ?? 0) / 60_000));
    haptic.confirm();
    toast(`Minuti di ${ids.length} atleti dalla partita monitorata`, 'success');
  };

  const filled = players.filter((p) => entries.get(p.id!)?.minutes != null).length;
  const focus = (i: number) => {
    const el = refs.current[i];
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      elevated
      title="Minuti giocati"
      subtitle={`${fmtLong(session.date)} · ${filled}/${players.length} inseriti`}
      footer={
        <Button variant="primary" size="lg" className="w-full" onClick={onClose}>
          Fatto
        </Button>
      }
    >
      {monitored && (
        <button type="button" onClick={() => void fromReport()} className="mb-3 flex w-full items-center gap-3 rounded-2xl bg-accent/10 px-3 py-3 text-left ring-1 ring-accent/40 active:scale-[0.99]">
          <Timer size={20} className="shrink-0 text-accent-light" />
          <span className="min-w-0 flex-1">
            <b className="block text-[15px]">Usa i minuti della partita monitorata</b>
            <span className="block truncate text-[13px] text-ink-muted">
              {monitored.game.home ? 'vs' : '@'} {monitored.game.opponent} · minuti esatti dal resoconto
            </span>
          </span>
        </button>
      )}
      <div className="overflow-hidden rounded-2xl bg-surface">
        {players.map((p, i) => {
          const e = entries.get(p.id!);
          const tl = entryTL({ rpe: e?.rpe ?? null, minutes: e?.minutes ?? session.minutes });
          return (
            <div key={p.id} className="flex min-h-[60px] items-center gap-3 border-t border-white/[.05] px-3 py-1.5 first:border-t-0">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{surnameFirst(p.name)}</span>
                <span className="block text-[12px] text-ink-muted">
                  {e?.rpe != null ? (
                    <>
                      RPE <b style={{ color: rpeColor(e.rpe) }}>{String(e.rpe).replace('.', ',')}</b> · TL <b className="text-ink">{tl != null ? Math.round(tl) : '–'}</b>
                    </>
                  ) : (
                    'RPE non ancora inserito'
                  )}
                </span>
              </span>
              <MinInput
                value={e?.minutes ?? null}
                placeholder={session.minutes}
                label={surnameFirst(p.name)}
                inputRef={(el) => (refs.current[i] = el)}
                onCommit={(v) => void setMinutes(session, p.id!, v)}
                onNext={() => focus(i + 1)}
              />
            </div>
          );
        })}
      </div>
      <p className={cx('mt-2 px-1 text-[12px] text-ink-faint')}>
        Vuoto = durata della seduta ({session.minutes}′). TL = RPE × minuti giocati dal singolo: l'analisi del carico usa questi minuti. Gli atleti possono votare dal link anche dopo: i minuti restano.
      </p>
    </Sheet>
  );
}
