import { surnameFirst } from '@/db/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, Printer, Share2, Timer, Trash } from 'lucide-react';
import { Sheet } from '@/components/ui/Sheet';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/misc';
import { Segmented } from '@/components/ui/Chip';
import type { Player, RpeEntry, TrainingSession } from '@/db/types';
import { SESSION_TYPES, SESSION_TYPE_LABEL, tlMinutes } from '@/db/types';
import { deleteSession, saveSession, setRpe, toLoadEntries } from '@/db/rpeRepo';
import { db } from '@/db/db';
import { deliverFile } from '@/lib/deliver';
import { teamLogoSrc } from '@/theme/apply';
import { LOAD_CONFIG, RPE_SCALE, athleteSeries, entryTL } from '@/engine/load';
import { intColor } from '@/lib/intColor';
import { fmtLong } from '@/lib/dates';
import { haptic } from '@/lib/haptics';
import { cx } from '@/lib/cx';
import { confirmDialog, toast } from '@/store/feedback';
import { useActiveTeam } from '@/db/hooks';
import { useCloud } from '@/cloud/client';
import { deleteSurvey, publishSurvey } from '@/cloud/surveys';
import { SurveyPanel } from './SurveyPanel';
import { RPE_DEFAULTS } from '@/config';
import { MinutesSheet, applyReportMinutes, findMonitoredGame } from './MinutesSheet';
import { useLiveQuery } from 'dexie-react-hooks';
import { SessionPrint, type SessionPrintData } from './SessionPrint';

export const rpeColor = (v: number | null | undefined) => (v == null ? undefined : intColor(v / 10));
const fmtRpe = (v: number) => String(v).replace('.', ',');

/** Scelta dell'RPE con la scala descrittiva (CR-10). */
function RpePicker({ player, entry, session, onPick, onClose }: { player: Player | null; entry?: RpeEntry; session: TrainingSession; onPick: (rpe: number | null, minutes: number | null) => void; onClose: () => void }) {
  const [minutes, setMinutes] = useState<string>('');
  useEffect(() => {
    if (player) setMinutes(entry?.minutes != null ? String(entry.minutes) : '');
  }, [player, entry]);
  const mins = minutes.trim() === '' ? null : Math.max(0, Number(minutes));
  return (
    <Sheet open={!!player} onClose={onClose} elevated title={player ? `#${player.number} ${surnameFirst(player.name)}` : ''} subtitle={session.type === 'partita' ? 'Quanto è stata faticosa la partita?' : "Quanto è stato faticoso l'allenamento?"}>
      <div className="grid gap-1.5">
        {[...RPE_SCALE].reverse().map((s) => {
          const on = entry?.rpe === s.value;
          return (
            <button
              key={s.value}
              onClick={() => {
                haptic.select();
                onPick(s.value, mins);
              }}
              className={cx('pressable flex min-h-[46px] items-center gap-3 rounded-xl border px-3 text-left', on ? 'border-accent bg-accent/15 shadow-glow' : 'border-line bg-night/40')}
            >
              <span className="w-10 text-center font-display text-[24px] font-extrabold tabular" style={{ color: rpeColor(s.value) }}>
                {fmtRpe(s.value)}
              </span>
              <span className="flex-1 text-[15px] font-semibold">{s.label}</span>
              {s.note && <span className="text-[12px] text-ink-muted">{s.note}</span>}
              {on && <Check size={18} className="text-accent-light" />}
            </button>
          );
        })}
      </div>
      <div className="mt-4 grid grid-cols-[1fr_auto] items-end gap-3">
        <Field label={session.type === 'partita' ? 'Minuti giocati (informativi)' : `Minuti per questo atleta (seduta: ${session.minutes}′)`} className="!mb-0">
          <input className="input" inputMode="numeric" placeholder={`${session.minutes}`} value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, '').slice(0, 3))} />
        </Field>
        <Button variant="danger" className="h-12" onClick={() => onPick(null, mins)}>
          Nessuna risposta
        </Button>
      </div>
    </Sheet>
  );
}

/** Work Load del giorno della seduta per ogni atleta, con le stesse formule dell'analisi. */
async function sessionWorkLoad(s: TrainingSession, players: Player[]) {
  const all = (await db.sessions.where('teamId').equals(s.teamId).toArray()).sort((a, b) => a.date.localeCompare(b.date));
  const rpe = await db.rpe.where('teamId').equals(s.teamId).toArray();
  const load = toLoadEntries(all, rpe, players);
  let win = LOAD_CONFIG.windowDays;
  try {
    win = Math.min(28, Math.max(2, Number(localStorage.getItem('bm-rpe-window')) || win));
  } catch {
    /* predefinita */
  }
  return { rpe, workLoad: new Map(players.map((p) => [p.id!, athleteSeries(load, p.id!, win).find((d) => d.date === s.date)?.acwr ?? null])) };
}

/** Seduta: data e durata (le inserisce lo staff) e RPE di ogni atleta. */
export function SessionSheet({ session, players, entries, readOnly, onClose }: { session: TrainingSession | null; players: Player[]; entries: RpeEntry[]; readOnly: boolean; onClose: () => void }) {
  const [draft, setDraft] = useState<TrainingSession | null>(session);
  const [picking, setPicking] = useState<Player | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [minutesOpen, setMinutesOpen] = useState(false);
  const [printing, setPrinting] = useState<(SessionPrintData & { at: number }) | null>(null);
  const team = useActiveTeam();
  const logged = useCloud((x) => !!x.session);
  const dirty = useRef(false);
  useEffect(() => {
    if (session) setDraft(session);
  }, [session]);
  const mine = useMemo(() => new Map(entries.filter((e) => e.sessionId === session?.id).map((e) => [e.playerId, e])), [entries, session?.id]);

  // partita: se è stata monitorata in Courtlab, i minuti si prendono in automatico dal resoconto
  const cur = draft ?? session;
  const isMatch = cur?.type === 'partita';
  const monitored = useLiveQuery(async () => (cur?.id != null && isMatch ? findMonitoredGame(cur) : null), [cur?.id, cur?.teamId, cur?.date, isMatch]);
  useEffect(() => {
    if (readOnly || !cur?.id || !isMatch || !monitored) return;
    let off = false;
    void applyReportMinutes(cur, players, monitored.report, true).then((n) => {
      if (n && !off) toast(`Minuti di ${n} atleti presi dal resoconto (${monitored.game.home ? 'vs' : '@'} ${monitored.game.opponent})`, 'success', 3500);
    });
    return () => {
      off = true;
    };
  }, [monitored, cur?.id, isMatch, readOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!draft && !session) return null;
  const s = draft ?? session!;
  const answered = players.filter((p) => mine.get(p.id!)?.rpe != null);
  const tls = answered.map((p) => entryTL({ rpe: mine.get(p.id!)!.rpe, minutes: tlMinutes(s, mine.get(p.id!)) }) ?? 0);
  const avgRpe = answered.length ? answered.reduce((a, p) => a + (mine.get(p.id!)!.rpe ?? 0), 0) / answered.length : null;
  const avgTl = tls.length ? tls.reduce((a, b) => a + b, 0) / tls.length : null;

  const update = async (p: Partial<TrainingSession>) => {
    const next = { ...s, ...p };
    setDraft(next);
    dirty.current = true;
    if (next.id && next.date && next.minutes > 0) await saveSession(next);
  };

  // chiudendo: se data o durata sono cambiate, aggiorna anche la pagina del link
  const close = () => {
    if (dirty.current && s.surveyToken && logged && team) publishSurvey(s, team, players, s.surveyOpen !== false).catch(() => toast('Link non aggiornato: riprova con Aggiorna', 'error'));
    dirty.current = false;
    onClose();
  };

  // PDF della seduta: condiviso (WhatsApp, email, Drive…) o, se il dispositivo non lo permette, scaricato
  const sharePdf = async () => {
    if (!team) return;
    setPdfBusy(true);
    try {
      const [{ buildSessionPdf, sessionPdfFileName }, { logoForPdf }] = await Promise.all([import('./sessionPdf'), import('@/features/report/pdf')]);
      const { rpe, workLoad } = await sessionWorkLoad(s, players);
      const doc = await buildSessionPdf({ session: s, team, players, entries: rpe.filter((e) => e.sessionId === s.id), workLoad, logo: await logoForPdf(teamLogoSrc(team)) });
      const r = await deliverFile(doc.output('blob'), sessionPdfFileName(s), 'share');
      haptic.confirm();
      if (r === 'downloaded') toast('PDF salvato nei download', 'success');
    } catch (e) {
      console.error(e);
      toast('PDF non riuscito', 'error');
    } finally {
      setPdfBusy(false);
    }
  };

  // stampa: pagina A4 con la finestra di stampa del sistema (stampante, AirPrint o "Salva come PDF")
  const print = async () => {
    if (!team) return;
    haptic.tap();
    try {
      const { rpe, workLoad } = await sessionWorkLoad(s, players);
      setPrinting({ session: s, team, players, entries: rpe.filter((e) => e.sessionId === s.id), workLoad, logo: teamLogoSrc(team), at: Date.now() });
    } catch (e) {
      console.error(e);
      toast('Stampa non riuscita', 'error');
    }
  };

  const pick = async (rpe: number | null, minutes: number | null) => {
    if (!picking) return;
    await setRpe(s, picking.id!, rpe, minutes);
    haptic.confirm();
    (document.activeElement as HTMLElement | null)?.blur();
    // passa al prossimo atleta senza risposta
    const idx = players.findIndex((p) => p.id === picking.id);
    const next = [...players.slice(idx + 1), ...players.slice(0, idx)].find((p) => mine.get(p.id!)?.rpe == null && p.id !== picking.id);
    setPicking(rpe != null && next ? next : null);
  };

  return (
    <>
      <Sheet
        open={!!session}
        onClose={close}
        wide
        title={`${SESSION_TYPE_LABEL[s.type]}`}
        subtitle={fmtLong(s.date)}
        footer={
          <div className="flex gap-3">
            {!readOnly && (
              <Button
                variant="danger"
                size="lg"
                className="px-4"
                aria-label="Elimina seduta"
                icon={<Trash size={20} />}
                onClick={async () => {
                  const ok = await confirmDialog({ title: 'Eliminare la seduta?', message: `Verranno eliminati anche i ${answered.length} RPE inseriti.`, confirmLabel: 'Elimina', danger: true });
                  if (!ok) return;
                  if (s.surveyToken && logged) await deleteSurvey(s.surveyToken).catch(() => undefined);
                  await deleteSession(s.id!);
                  toast('Seduta eliminata');
                  onClose();
                }}
              />
            )}
            <Button variant="primary" size="lg" className="flex-1" onClick={close}>
              {readOnly ? 'Chiudi' : 'Fatto'}
            </Button>
          </div>
        }
      >
        <fieldset disabled={readOnly} className="min-w-0">
          <Segmented className="mb-4" value={s.type} onChange={(t) => {
              haptic.select();
              // durata preimpostata: 120′ per la partita, 90′ per l'allenamento (se non era stata cambiata)
              const swap = t === 'partita' ? s.minutes === RPE_DEFAULTS.trainingMinutes : s.minutes === RPE_DEFAULTS.matchMinutes;
              void update({ type: t, ...(swap ? { minutes: t === 'partita' ? RPE_DEFAULTS.matchMinutes : RPE_DEFAULTS.trainingMinutes } : {}) });
            }} options={SESSION_TYPES.map((t) => ({ value: t, label: SESSION_TYPE_LABEL[t] }))} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Data">
              <input type="date" className="input" value={s.date} onChange={(e) => void update({ date: e.target.value })} />
            </Field>
            <Field label={s.type === 'partita' ? 'Durata seduta (min)' : 'Durata (minuti)'}>
              <input className="input" inputMode="numeric" value={s.minutes || ''} onChange={(e) => void update({ minutes: Number(e.target.value.replace(/\D/g, '').slice(0, 3)) })} />
            </Field>
          </div>
          {s.type === 'partita' && (
            <p className="-mt-2 mb-3 px-1 text-[12px] leading-snug text-ink-faint">
              Durata dal riscaldamento alla sirena finale (preimpostata 120′). Carico = RPE × durata: l'RPE di ognuno tiene già conto di quanto ha giocato.
            </p>
          )}
          <p className="-mt-1 mb-4 px-1 text-[14px] text-ink-muted">
            <b className="text-ink">
              {answered.length}/{players.length}
            </b>{' '}
            risposte · RPE medio{' '}
            <b style={{ color: rpeColor(avgRpe) }}>{avgRpe == null ? '–' : avgRpe.toFixed(1).replace('.', ',')}</b> · TL medio <b className="text-ink">{avgTl == null ? '–' : Math.round(avgTl)}</b>
          </p>
        </fieldset>
        {answered.length > 0 && (
          <div className="mb-4 grid grid-cols-2 gap-2">
            <Button disabled={pdfBusy} icon={<Share2 size={18} />} onClick={() => void sharePdf()}>
              {pdfBusy ? 'Creazione…' : 'Invia PDF'}
            </Button>
            <Button icon={<Printer size={18} />} onClick={() => void print()}>
              Stampa
            </Button>
          </div>
        )}
        <fieldset disabled={readOnly} className="min-w-0">
          {!readOnly && s.id != null && s.type === 'partita' && (
            <button type="button" onClick={() => (haptic.tap(), setMinutesOpen(true))} className="mb-4 flex min-h-[52px] w-full items-center gap-3 rounded-2xl bg-surface px-3 text-left active:bg-white/[.04]">
              <Timer size={20} className="shrink-0 text-accent-light" />
              <span className="min-w-0 flex-1">
                <b className="block text-[15px]">Minuti giocati</b>
                <span className="block text-[12px] text-ink-muted">
                  {(() => {
                    const n = players.filter((p) => mine.get(p.id!)?.minutes != null).length;
                    if (monitored) return `Dal resoconto (${monitored.game.home ? 'vs' : '@'} ${monitored.game.opponent}) · ${n}/${players.length}`;
                    return n ? `${n}/${players.length} inseriti · informativi` : 'Informativi: inseriscili per ogni giocatore';
                  })()}
                </span>
              </span>
              <ChevronRight size={18} className="text-ink-faint" />
            </button>
          )}
          {!readOnly && s.id != null && <SurveyPanel session={s} players={players} missing={players.length - answered.length} />}
          <div className="overflow-hidden rounded-2xl bg-surface">
            {players.map((p) => {
              const e = mine.get(p.id!);
              return (
                <button key={p.id} onClick={() => (haptic.tap(), setPicking(p))} className="flex min-h-[56px] w-full items-center gap-3 border-t border-white/[.05] px-3 py-1.5 text-left first:border-t-0 active:bg-white/[.04]">
                  <span className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-surface-3 font-display text-sm font-bold">
                    {p.photo ? <img src={p.photo} alt="" className="h-full w-full object-cover" /> : p.number || '–'}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold">{surnameFirst(p.name)}</span>
                    {e?.rpe != null ? (
                      <span className="block truncate text-[12px] text-ink-muted">
                        {RPE_SCALE.find((x) => x.value === e.rpe)?.label ?? ''}
                        {e.minutes != null ? ` · ${e.minutes}′` : ''}
                        {e.source === 'atleta' ? ' · dal link' : ''}
                      </span>
                    ) : (
                      e?.minutes != null && <span className="block truncate text-[12px] text-ink-muted">{e.minutes}′ giocati · RPE da inserire</span>
                    )}
                  </span>
                  <span className={cx('w-10 text-center font-display text-[24px] font-extrabold tabular', e?.rpe == null && 'text-ink-faint')} style={e?.rpe != null ? { color: rpeColor(e.rpe) } : undefined}>
                    {e?.rpe != null ? fmtRpe(e.rpe) : '–'}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>
      </Sheet>
      {!readOnly && s.id != null && <MinutesSheet session={s} players={players} entries={mine} monitored={monitored} open={minutesOpen} onClose={() => setMinutesOpen(false)} />}
      {printing && <SessionPrint key={printing.at} data={printing} onDone={() => setPrinting(null)} />}
      {!readOnly && <RpePicker player={picking} entry={picking ? mine.get(picking.id!) : undefined} session={s} onPick={pick} onClose={() => setPicking(null)} />}
    </>
  );
}
