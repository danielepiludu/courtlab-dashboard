import { useEffect, useMemo, useRef, useState } from 'react';
import { BellRing, CalendarPlus, Check, FileUp, TriangleAlert } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Sheet } from '@/components/ui/Sheet';
import { Button } from '@/components/ui/Button';
import { db } from '@/db/db';
import { deliverFile } from '@/lib/deliver';
import { fmtLong, todayISO } from '@/lib/dates';
import { haptic } from '@/lib/haptics';
import { cx } from '@/lib/cx';
import { toast } from '@/store/feedback';
import { buildGrid, labelKey, overlaps, planWeek, weekKey, type PlannedEvent, type RuleMode, type ScheduleGrid, type ScheduleRules } from './parse';
import { eventsToIcs, loadRules, saveRules, saveWeek } from './scheduleRepo';
import { askNotificationPermission } from './useReminderAlarm';

const MODES: { value: RuleMode; label: string }[] = [
  { value: 'none', label: 'Non mia' },
  { value: 'all', label: 'Tutti gli allenamenti' },
  { value: 'gym', label: 'Solo palestra (GR)' },
  { value: 'pick', label: 'Una seduta (scelgo io)' },
];

const dayLabel = (iso: string) => fmtLong(iso, false);

/** Importa l'orario settimanale (PDF): anteprima degli impegni delle mie squadre, poi salvataggio. */
export function ScheduleImportSheet({ open, onClose, teamId }: { open: boolean; onClose: () => void; teamId: number }) {
  const input = useRef<HTMLInputElement>(null);
  const [rules, setRules] = useState<ScheduleRules | null>(null);
  const [grid, setGrid] = useState<ScheduleGrid | null>(null);
  const [plan, setPlan] = useState<PlannedEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [editRules, setEditRules] = useState(false);
  const [saved, setSaved] = useState<number | null>(null);
  const [replacing, setReplacing] = useState(false);

  useEffect(() => {
    if (!open) return;
    setGrid(null);
    setPlan([]);
    setSaved(null);
    setEditRules(false);
    void loadRules().then(setRules);
  }, [open]);

  // ricalcola l'anteprima quando cambiano le regole (mantenendo le scelte fatte a mano dove possibile)
  useEffect(() => {
    if (!grid || !rules) return;
    setPlan((prev) => {
      const manual = new Map(prev.map((p) => [p.key, p.selected]));
      return planWeek(grid, rules).map((p) => (manual.has(p.key) ? { ...p, selected: manual.get(p.key)! } : p));
    });
  }, [grid, rules]);

  const pick = async (file: File) => {
    setBusy(true);
    try {
      const { extractPdf } = await import('./pdfExtract');
      const g = buildGrid(await extractPdf(await file.arrayBuffer()), todayISO());
      if (!g) {
        toast("Non riconosco la griglia dell'orario in questo PDF", 'error', 4000);
        return;
      }
      const existing = await db.events.where('week').equals(weekKey(g)).filter((e) => e.teamId === teamId).count();
      setReplacing(existing > 0);
      setPlan([]);
      setGrid(g);
      haptic.confirm();
    } catch (e) {
      console.error(e);
      toast('PDF non leggibile', 'error');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  const changeRule = (label: string, patch: Partial<ScheduleRules[string]>) => {
    if (!rules) return;
    const k = labelKey(label);
    const next = { ...rules, [k]: { ...(rules[k] ?? { mode: 'none' }), ...patch } };
    if (next[k].mode === 'none') delete next[k];
    setRules(next);
    void saveRules(next);
  };

  const conflicts = useMemo(() => overlaps(plan), [plan]);
  const chosen = plan.filter((p) => p.selected);
  const byDay = useMemo(() => {
    const m = new Map<string, PlannedEvent[]>();
    for (const p of plan) m.set(p.date, [...(m.get(p.date) ?? []), p]);
    return [...m.entries()];
  }, [plan]);

  const save = async () => {
    if (!grid) return;
    setBusy(true);
    try {
      const n = await saveWeek(teamId, weekKey(grid), plan);
      haptic.confirm();
      setSaved(n);
    } finally {
      setBusy(false);
    }
  };

  const exportIcs = async () => {
    if (!grid) return;
    const evs = await db.events.where('week').equals(weekKey(grid)).filter((e) => e.teamId === teamId).toArray();
    const name = `orario-${weekKey(grid)}.ics`;
    const r = await deliverFile(new Blob([eventsToIcs(evs)], { type: 'text/calendar' }), name, 'share');
    if (r === 'downloaded') toast('File del calendario salvato: aprilo per aggiungere gli impegni', 'success', 4000);
  };

  // promemoria RPE da oggi in poi (per chi ha già aggiunto gli allenamenti al calendario)
  const upcoming = useLiveQuery(async () => (open ? (await db.events.where('teamId').equals(teamId).toArray()).filter((e) => e.rpe && e.date >= todayISO()) : []), [open, teamId]) ?? [];
  const exportReminders = async () => {
    const evs = [...upcoming].sort((a, b) => a.date.localeCompare(b.date) || a.end.localeCompare(b.end));
    const r = await deliverFile(new Blob([eventsToIcs(evs, { onlyReminders: true })], { type: 'text/calendar' }), `promemoria-rpe-${todayISO()}.ics`, 'share');
    if (r === 'downloaded') toast('File dei promemoria salvato: aprilo per aggiungerli al calendario', 'success', 4000);
  };

  const week = grid ? `${dayLabel(grid.dates[0]!)} – ${dayLabel(grid.dates[6]!)}` : '';

  return (
    <Sheet
      open={open}
      onClose={onClose}
      wide
      title="Orario settimanale"
      subtitle={grid ? week : 'PDF della società: squadre in riga, giorni in colonna'}
      footer={
        saved != null ? (
          <div className="grid grid-cols-2 gap-2">
            <Button size="lg" icon={<CalendarPlus size={20} />} onClick={() => void exportIcs()}>
              Calendario
            </Button>
            <Button
              variant="primary"
              size="lg"
              onClick={() => {
                // avvisi di fine allenamento anche come notifica del telefono
                askNotificationPermission();
                onClose();
              }}
            >
              Fatto
            </Button>
          </div>
        ) : grid ? (
          <Button variant="primary" size="lg" className="w-full" disabled={busy || !chosen.length} icon={<Check size={20} />} onClick={() => void save()}>
            {replacing ? 'Aggiorna' : 'Salva'} {chosen.length} impegni
          </Button>
        ) : (
          <Button variant="primary" size="lg" className="w-full" disabled={busy} icon={<FileUp size={20} />} onClick={() => input.current?.click()}>
            {busy ? 'Lettura…' : 'Scegli il PDF'}
          </Button>
        )
      }
    >
      <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} />

      {saved != null ? (
        <div className="py-4 text-center">
          <div className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-full bg-ok/15 text-ok">
            <Check size={28} />
          </div>
          <b className="block text-[17px]">{saved} impegni salvati</b>
          <p className="mt-2 text-[14px] leading-snug text-ink-muted">
            Li trovi nel calendario della Home. A fine di ogni allenamento tecnico con l'RPE, Courtlab ti ricorda di mandarlo.
            <br />
            Con <b className="text-ink">Calendario</b> li aggiungi al calendario del telefono, con un evento «Manda RPE» all'ora di fine di ogni allenamento tecnico e il suo avviso: arriva anche ad app chiusa.
          </p>
        </div>
      ) : !grid ? (
        <div className="py-2 text-[14px] leading-relaxed text-ink-muted">
          <p>Carica il PDF dell'orario della settimana (quello che arriva su WhatsApp: salvalo nel telefono, poi sceglilo qui).</p>
          <p className="mt-2">Courtlab legge la griglia, tiene solo le tue squadre e ti mostra gli impegni da confermare. Se ricarichi la stessa settimana, l'orario viene aggiornato.</p>
          {upcoming.length > 0 && (
            <div className="mt-4 rounded-2xl bg-surface p-3">
              <b className="block text-[15px] text-ink">Promemoria RPE nel calendario</b>
              <p className="mt-1 text-[13px] leading-snug">
                {upcoming.length} {upcoming.length === 1 ? 'evento' : 'eventi'} «Manda RPE» all'ora di fine degli allenamenti tecnici, con avviso. Solo i promemoria: gli allenamenti già aggiunti non si duplicano.
              </p>
              <Button className="mt-2 w-full" icon={<BellRing size={18} />} onClick={() => void exportReminders()}>
                Aggiungi i promemoria
              </Button>
            </div>
          )}
        </div>
      ) : (
        <>
          {replacing && <p className="mb-3 rounded-xl bg-white/[.05] px-3 py-2 text-[13px] text-ink-muted">Questa settimana era già stata caricata: salvando, l'orario viene aggiornato.</p>}

          {conflicts.length > 0 && (
            <div className="mb-3 rounded-xl bg-warn/10 px-3 py-2.5 text-[13px] ring-1 ring-warn/40">
              {conflicts.map(([a, b]) => (
                <p key={a.key + b.key} className="flex gap-2 leading-snug">
                  <TriangleAlert size={16} className="mt-px shrink-0 text-warn" />
                  <span>
                    <b className="first-letter:uppercase">{dayLabel(a.date)}</b>: {a.group} {a.start}–{a.end} e {b.group} {b.start}–{b.end} si sovrappongono
                  </span>
                </p>
              ))}
            </div>
          )}

          {byDay.length === 0 && <p className="py-4 text-center text-[14px] text-ink-faint">Nessun allenamento delle tue squadre in questo orario.</p>}
          {byDay.map(([date, evs]) => (
            <section key={date} className="mb-3">
              <h3 className="mb-1 px-1 text-[13px] font-semibold text-ink-muted first-letter:uppercase">{dayLabel(date)}</h3>
              <div className="overflow-hidden rounded-2xl bg-surface">
                {evs.map((e) => (
                  <button
                    key={e.key}
                    type="button"
                    onClick={() => (haptic.tap(), setPlan((p) => p.map((x) => (x.key === e.key ? { ...x, selected: !x.selected } : x))))}
                    className={cx('flex w-full items-center gap-3 border-t border-white/[.05] px-3 py-2.5 text-left first:border-t-0', !e.selected && 'opacity-45')}
                  >
                    <span className={cx('grid h-6 w-6 shrink-0 place-items-center rounded-md border-2', e.selected ? 'border-accent bg-accent text-on-accent' : 'border-ink-faint')}>{e.selected && <Check size={14} strokeWidth={3} />}</span>
                    <span className="w-[76px] shrink-0 font-display text-[16px] font-bold tabular">
                      {e.start}
                      <span className="block text-[12px] font-semibold text-ink-muted">{e.end}</span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <b className="text-[15px]">{e.group}</b>
                        <span className={cx('rounded px-1.5 text-[11px] font-bold', e.kind === 'palestra' ? 'bg-white/10 text-ink-muted' : 'bg-accent/15 text-accent-light')}>{e.kind === 'palestra' ? 'Palestra' : 'Tecnico'}</span>
                        {e.rpe && <span className="rounded bg-brand/20 px-1.5 text-[11px] font-bold text-brand-text">RPE {e.minutes}′</span>}
                      </span>
                      <span className="block truncate text-[12px] text-ink-muted">
                        {e.detail}
                        {e.venue ? ` · ${e.venue}` : ''}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ))}

          <button type="button" onClick={() => setEditRules((v) => !v)} className="mb-2 mt-1 flex h-10 w-full items-center justify-between rounded-xl px-1 text-[14px] font-semibold text-accent-light">
            Le mie squadre nell'orario
            <span className="text-[12px] text-ink-muted">{editRules ? 'Chiudi' : 'Modifica'}</span>
          </button>
          {editRules && rules && (
            <div className="overflow-hidden rounded-2xl bg-surface">
              {grid.rows.map((r) => {
                const rule = rules[labelKey(r.label)];
                const mode = rule?.mode ?? 'none';
                return (
                  <div key={r.label} className="border-t border-white/[.05] px-3 py-2 first:border-t-0">
                    <div className="flex items-center gap-2">
                      <b className={cx('min-w-0 flex-1 truncate text-[14px]', mode === 'none' && 'font-medium text-ink-muted')}>{r.label}</b>
                      <select className="input !h-10 !w-auto !py-0 !text-[14px]" value={mode} onChange={(e) => changeRule(r.label, { mode: e.target.value as RuleMode })} aria-label={`Regola per ${r.label}`}>
                        {MODES.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    {mode === 'all' && (
                      <label className="mt-1.5 flex items-center gap-2 text-[13px] text-ink-muted">
                        <input type="checkbox" className="h-5 w-5 accent-accent" checked={!!rule?.rpe} onChange={(e) => changeRule(r.label, { rpe: e.target.checked })} />
                        Promemoria RPE a fine allenamento tecnico
                      </label>
                    )}
                    {mode === 'pick' && <p className="mt-1 text-[12px] text-ink-faint">Preseleziona {rule?.pickMinMinutes ? `la seduta di ${rule.pickMinMinutes / 60} ore` : 'la seduta'}{rule?.pickVenue ? ` al ${rule.pickVenue}` : ''}; le altre restano da spuntare a mano.</p>}
                  </div>
                );
              })}
            </div>
          )}
          <p className="mt-2 px-1 text-[12px] text-ink-faint">Palestra = blocchi GR1/GR2 (o PF) uniti in un unico impegno. Tecnico = BK, Rosso/Blu o solo orario. Le partite non vengono inserite.</p>
          <Button className="mt-3 w-full" onClick={() => input.current?.click()} icon={<FileUp size={18} />}>
            Scegli un altro PDF
          </Button>
        </>
      )}
    </Sheet>
  );
}
