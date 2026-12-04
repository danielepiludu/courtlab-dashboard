import { surnameFirst } from '@/db/types';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Clock3, Flame, FileDown, MapPin, Plane, Repeat, Share2, Timer, Trash, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Segmented } from '@/components/ui/Chip';
import { Num } from '@/components/ui/Num';
import { initialsOf } from '@/components/ui/Avatar';
import { TeamLogo } from '@/components/TeamLogo';
import { useMountTransition } from '@/components/ui/Sheet';
import { db } from '@/db/db';
import { LOAD_LEVELS, fmtInt, fmtLoad, loadLevel, loadToIntScale } from '@/engine/int';
import { INT_LEVELS } from '@/engine/intConfig';
import { useBackClose } from '@/lib/backNav';
import { fmtLong } from '@/lib/dates';
import { haptic } from '@/lib/haptics';
import { cx } from '@/lib/cx';
import { toast } from '@/store/feedback';
import { useUI } from '@/store/ui';
import { teamLogoSrc } from '@/theme/apply';
import { mmss } from '@/features/live/liveModel';
import { intColor } from '@/features/live/PlayerCards';
import { IntSparkline, type PeriodSpan } from './IntSparkline';
import { askDeleteGame } from './deleteGame';
import { summarize, type PlayerSummary } from './reportModel';
import { logoForPdf, reportPdfFile } from './pdf';
import { deliverFile } from '@/lib/deliver';

type SortKey = 'minutes' | 'load' | 'peak' | 'number';
const OUTCOME = { W: 'Vittoria', L: 'Sconfitta', D: 'Pareggio' } as const;

function Leader({ icon, label, p, value, photo }: { icon: React.ReactNode; label: string; p?: PlayerSummary; value: string; photo?: string }) {
  return (
    <div className="card flex min-w-0 items-center gap-3 p-3">
      <div className="relative shrink-0">
        <div className="grid h-12 w-12 place-items-center overflow-hidden rounded-full bg-gradient-to-br from-bar to-surface-3 font-display text-lg font-bold ring-2 ring-white/10">
          {photo ? <img src={photo} alt="" className="h-full w-full object-cover" /> : p ? initialsOf(p.name) || p.number : '–'}
        </div>
        <span className="absolute -bottom-1 -right-1 grid h-6 w-6 place-items-center rounded-full bg-accent text-on-accent ring-2 ring-surface">{icon}</span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[10.5px] font-bold uppercase tracking-widest text-ink-muted">{label}</div>
        <div className="truncate text-[14px] font-bold">{p ? `#${p.number} ${surnameFirst(p.name)}` : '—'}</div>
      </div>
      <Num value={value} className="text-[26px]" />
    </div>
  );
}

function PlayerRow({ p, photo, durationMs, marks, spans }: { p: PlayerSummary; photo?: string; durationMs: number; marks: { t: number; label: string }[]; spans: PeriodSpan[] }) {
  const peakC = intColor(p.intPeak);
  const onC = intColor(p.intOnCourt);
  const loadC = intColor(loadToIntScale(p.load));
  return (
    <div className="card grid gap-x-4 gap-y-2 p-3 sm:grid-cols-[minmax(170px,1.1fr)_minmax(250px,1.4fr)_minmax(160px,1fr)] sm:items-center">
      <div className="flex min-w-0 items-center gap-3">
        <div className="relative shrink-0">
          <div className="grid h-11 w-11 place-items-center overflow-hidden rounded-full bg-gradient-to-br from-bar to-surface-3 font-display font-bold ring-2 ring-white/10">
            {photo ? <img src={photo} alt="" className="h-full w-full object-cover" /> : initialsOf(p.name) || p.number}
          </div>
          <span className="absolute -bottom-1 -right-1.5 grid h-[22px] min-w-[22px] place-items-center rounded-full bg-brand px-1 font-display text-[13px] font-extrabold leading-none text-on-brand ring-2 ring-surface">{p.number || '–'}</span>
        </div>
        <div className="min-w-0">
          <b className="block truncate text-[15px] leading-tight">{surnameFirst(p.name)}</b>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] font-bold text-ink-muted">
            {p.starter && <span className="rounded bg-white/10 px-1.5">Titolare</span>}
            {p.playedMs === 0 ? <span className="rounded bg-white/5 px-1.5 text-ink-faint">Non entrato</span> : <span>{p.entries === 1 ? '1 ingresso' : `${p.entries} ingressi`}</span>}
          </div>
        </div>
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        <div className="rounded-lg bg-black/30 px-2 py-1.5 ring-1 ring-white/5">
          <div className="text-[9.5px] font-bold uppercase text-ink-muted">Minuti</div>
          <Num value={mmss(p.playedMs)} className="text-[20px]" />
        </div>
        <div className="rounded-lg bg-black/30 px-2 py-1.5 ring-1 ring-white/5" title={Number.isFinite(p.load) ? `Carico ${loadLevel(p.load).toLowerCase()}` : undefined}>
          <div className="text-[9.5px] font-bold uppercase text-ink-muted">Carico</div>
          <Num value={p.playedMs ? fmtLoad(p.load) : '–'} className="text-[20px]" style={{ color: p.playedMs && Number.isFinite(p.load) ? loadC : undefined }} />
        </div>
        <div className="rounded-lg bg-black/30 px-2 py-1.5 ring-1 ring-white/5">
          <div className="text-[9.5px] font-bold uppercase text-ink-muted">INT campo</div>
          <Num value={Number.isFinite(p.intOnCourt) ? fmtInt(p.intOnCourt) : '–'} className="text-[20px]" style={{ color: Number.isFinite(p.intOnCourt) ? onC : undefined }} />
        </div>
        <div className="rounded-lg bg-black/30 px-2 py-1.5 ring-1 ring-white/5">
          <div className="text-[9.5px] font-bold uppercase text-ink-muted">INT picco</div>
          <Num value={fmtInt(p.intPeak)} className="text-[20px]" style={{ color: peakC, textShadow: p.intPeak > 0.6 ? `0 0 10px ${peakC}` : undefined }} />
        </div>
      </div>
      <IntSparkline series={p.series} durationMs={durationMs} marks={marks} spans={spans} height={46} className="block" />
    </div>
  );
}

function Scale({ items }: { items: { label: string; range: string; color: string }[] }) {
  return (
    <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-4">
      {items.map((x) => (
        <span key={x.label} className="flex items-center gap-1.5 text-[12px]">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: x.color }} />
          <b className="text-ink">{x.label}</b> <span className="tabular text-ink-faint">{x.range}</span>
        </span>
      ))}
    </div>
  );
}

/** Resoconto finale di una partita (aperto a fine partita o dalla tab Resoconti). */
export function ReportScreen() {
  const gameId = useUI((s) => s.reportGameId);
  const close = useUI((s) => s.closeReport);
  const open = gameId != null;
  const { mounted, shown } = useMountTransition(open, 260);
  useBackClose(open, close);
  const [sort, setSort] = useState<SortKey>('minutes');
  const [busy, setBusy] = useState(false);

  const data = useLiveQuery(async () => {
    if (gameId == null) return null;
    const [report, game] = await Promise.all([db.reports.get(gameId), db.games.get(gameId)]);
    const team = await db.teams.get(report?.teamId ?? game?.teamId ?? -1);
    const photos = report ? await db.players.bulkGet(report.players.map((p) => p.id)) : [];
    return { report, game, team, photos: Object.fromEntries(photos.filter(Boolean).map((p) => [p!.id!, p!.photo])) as Record<number, string | undefined> };
  }, [gameId]);

  const summary = useMemo(() => (data?.report ? summarize(data.report) : null), [data?.report]);

  // PDF preparato in anticipo, così «Condividi» parte subito al tocco
  const [pdf, setPdf] = useState<{ blob: Blob; name: string } | null>(null);
  useEffect(() => {
    setPdf(null);
    const game = data?.game;
    const team = data?.team;
    if (!summary || !game || !team) return;
    let off = false;
    const t = setTimeout(async () => {
      try {
        const file = await reportPdfFile({ summary, team, game, logo: await logoForPdf(teamLogoSrc(team)) });
        if (!off) setPdf(file);
      } catch (e) {
        console.error('PDF del resoconto non preparato', e);
      }
    }, 500);
    return () => {
      off = true;
      clearTimeout(t);
    };
  }, [summary, data?.game, data?.team]);
  const players = useMemo(() => {
    if (!summary) return [];
    const list = [...summary.players];
    if (sort === 'load') list.sort((a, b) => (b.load || 0) - (a.load || 0) || b.playedMs - a.playedMs);
    if (sort === 'peak') list.sort((a, b) => b.intPeak - a.intPeak);
    if (sort === 'number') list.sort((a, b) => Number(a.number || 999) - Number(b.number || 999));
    return list;
  }, [summary, sort]);

  if (!mounted) return null;
  const { game, team } = data ?? {};

  const doExport = async (mode: 'download' | 'share') => {
    if (!summary || !game || !team || busy) return;
    setBusy(true);
    haptic.select();
    try {
      // il PDF già pronto si condivide subito, nel tocco stesso (su iPhone è necessario)
      const file = pdf ?? (await reportPdfFile({ summary, team, game, logo: await logoForPdf(teamLogoSrc(team)) }));
      const r = await deliverFile(file.blob, file.name, mode);
      if (r !== 'cancelled') toast(r === 'shared' ? 'PDF condiviso' : 'PDF salvato nei download', 'success');
    } catch (e) {
      console.error(e);
      const why = (e as Error)?.message?.slice(0, 80);
      toast(`Esportazione PDF non riuscita${why ? ` (${why})` : ''}`, 'error', 6000);
    } finally {
      setBusy(false);
    }
  };

  const canShare = typeof navigator !== 'undefined' && 'canShare' in navigator;
  const left = game?.home ? summary?.us : summary?.them;
  const right = game?.home ? summary?.them : summary?.us;

  return createPortal(
    <div className={cx('fixed inset-0 z-50 flex flex-col bg-night transition duration-[260ms] ease-out', shown ? 'translate-y-0 opacity-100' : 'translate-y-6 opacity-0')}>
      <header className="shrink-0 border-b border-white/5 bg-bar" style={{ paddingTop: 'var(--safe-top)' }}>
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-2 px-2 sm:px-4">
          <button onClick={close} aria-label="Chiudi resoconto" className="grid h-11 w-11 place-items-center rounded-full active:scale-90">
            <X size={24} />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-display text-[24px] font-bold leading-none tracking-wide">Resoconto</h1>
            {game && <div className="mt-1 truncate text-[13px] text-ink-muted">{fmtLong(game.date)}</div>}
          </div>
          {game && !team?.archived && (
            <Button
              size="icon"
              aria-label="Elimina partita"
              onClick={async () => {
                if (await askDeleteGame(game)) close();
              }}
              icon={<Trash size={19} />}
            />
          )}
          {canShare && (
            <Button size="icon" aria-label="Condividi PDF" disabled={!summary || busy} onClick={() => doExport('share')} icon={<Share2 size={20} />} />
          )}
          <Button variant="primary" size="sm" disabled={!summary || busy} icon={<FileDown size={18} />} onClick={() => doExport('download')}>
            <span className="hidden sm:inline">Esporta</span> PDF
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-5xl px-3 pb-10 pt-4 sm:px-4" style={{ paddingBottom: 'calc(var(--safe-bottom) + 32px)' }}>
          {data === undefined ? null : !game ? (
            <div className="card p-6 text-center text-ink-muted">Partita non trovata.</div>
          ) : (
            <>
              {/* Tabellone */}
              <div className="anim-rise relative overflow-hidden rounded-3xl border border-white/5 bg-gradient-to-br from-bar via-surface to-surface p-5 shadow-card">
                <div className="flex items-center justify-center gap-3 sm:gap-6">
                  <div className="flex min-w-0 flex-1 flex-col items-center gap-2 text-center">
                    {game.home ? <TeamLogo team={team} size={56} /> : <span className="grid h-14 w-14 place-items-center rounded-full bg-white/10 font-display text-xl font-bold">{game.opponent.slice(0, 2).toUpperCase()}</span>}
                    <b className="line-clamp-2 text-[13px] leading-tight sm:text-[15px]">{game.home ? team?.name : game.opponent}</b>
                  </div>
                  <div className="flex flex-col items-center">
                    <div className="flex items-baseline gap-2">
                      <Num value={left ?? game.scoreUs ?? 0} className="text-[56px] sm:text-[72px]" />
                      <span className="font-display text-3xl text-ink-faint">–</span>
                      <Num value={right ?? game.scoreThem ?? 0} className="text-[56px] sm:text-[72px]" />
                    </div>
                    {summary && (
                      <span className={cx('mt-1 rounded-full px-3 py-1 text-[12px] font-extrabold uppercase tracking-widest', summary.outcome === 'W' ? 'bg-ok/20 text-ok' : summary.outcome === 'L' ? 'bg-brand/20 text-brand-text' : 'bg-white/10 text-ink-muted')}>
                        {OUTCOME[summary.outcome]}
                      </span>
                    )}
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col items-center gap-2 text-center">
                    {!game.home ? <TeamLogo team={team} size={56} /> : <span className="grid h-14 w-14 place-items-center rounded-full bg-white/10 font-display text-xl font-bold">{game.opponent.slice(0, 2).toUpperCase()}</span>}
                    <b className="line-clamp-2 text-[13px] leading-tight sm:text-[15px]">{game.home ? game.opponent : team?.name}</b>
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[13px] text-ink-muted">
                  <span className="flex items-center gap-1">
                    {game.home ? <MapPin size={14} /> : <Plane size={14} />} {game.home ? 'Casa' : 'Trasferta'} · ore {game.time}
                  </span>
                  {summary?.started && (
                    <>
                      <span>{summary.overtimes ? `4 quarti + ${summary.overtimes} OT` : `${summary.periods} ${summary.periods === 1 ? 'quarto' : 'quarti'}`}</span>
                      <span className="flex items-center gap-1">
                        <Timer size={14} /> {Math.round(summary.durationMs / 60_000)} min reali
                      </span>
                    </>
                  )}
                </div>
              </div>

              {!summary ? (
                <div className="mt-4 rounded-2xl border border-dashed border-line p-5 text-center text-[14px] text-ink-muted">
                  Per questa partita non ci sono dati di minuti e INT (inserita senza usare la schermata partita).
                </div>
              ) : (
                <>
                  {/* Migliori */}
                  <div className="mt-4 grid gap-2 sm:grid-cols-3">
                    <Leader icon={<Clock3 size={13} />} label="Più minuti" p={summary.leaders.minutes} value={summary.leaders.minutes ? mmss(summary.leaders.minutes.playedMs) : '–'} photo={summary.leaders.minutes && data?.photos[summary.leaders.minutes.id]} />
                    <Leader icon={<Flame size={13} />} label="Carico più alto" p={summary.leaders.load} value={summary.leaders.load ? fmtLoad(summary.leaders.load.load) : '–'} photo={summary.leaders.load && data?.photos[summary.leaders.load.id]} />
                    <Leader icon={<Repeat size={13} />} label="Più ingressi" p={summary.leaders.entries} value={summary.leaders.entries ? String(summary.leaders.entries.entries) : '–'} photo={summary.leaders.entries && data?.photos[summary.leaders.entries.id]} />
                  </div>

                  {/* Giocatori */}
                  <div className="mb-2 mt-6 flex flex-wrap items-end justify-between gap-2 px-1">
                    <h2 className="font-display text-[13px] font-bold uppercase tracking-[0.18em] text-ink-muted">Convocati · {players.length}</h2>
                    <Segmented
                      className="w-full sm:w-[380px]"
                      value={sort}
                      onChange={setSort}
                      options={[
                        { value: 'minutes', label: 'Minuti' },
                        { value: 'load', label: 'Carico' },
                        { value: 'peak', label: 'Picco' },
                        { value: 'number', label: 'Numero' },
                      ]}
                    />
                  </div>
                  <div className="stagger space-y-2">
                    {players.map((p) => (
                      <PlayerRow key={p.id} p={p} photo={data?.photos[p.id]} durationMs={summary.durationMs} marks={summary.periodMarks} spans={summary.periodSpans} />
                    ))}
                  </div>

                  {/* Legenda */}
                  <div className="mt-5 grid gap-3 rounded-2xl bg-surface p-4 text-[12.5px] leading-relaxed text-ink-muted sm:grid-cols-2">
                    <div>
                      <b className="text-ink">Carico (0–100)</b>: quanto è costata la partita. Sono i minuti in campo pesati per l'INT del momento: <b className="text-ink">100</b> = tutti i 40 minuti senza mai uscire. A parità di minuti è più alto per chi li ha giocati di fila: 10 minuti di fila ≈ 15, gli stessi 10 in due volte da 5 ≈ 8.
                      <Scale items={LOAD_LEVELS.map((l, i) => ({ label: l.label, range: i < LOAD_LEVELS.length - 1 ? `${l.from}–${LOAD_LEVELS[i + 1].from}` : `oltre ${l.from}`, color: intColor(loadToIntScale(l.from + 1)) }))} />
                    </div>
                    <div>
                      <b className="text-ink">INT (0–1)</b>: fatica del momento, sale col tempo in campo di fila e cala in panchina. <b className="text-ink">Campo</b> = media mentre giocava (quanto erano duri i suoi minuti); <b className="text-ink">picco</b> = valore massimo.
                      <Scale items={INT_LEVELS.map((l, i) => ({ label: l.label, range: i < INT_LEVELS.length - 1 ? `${fmtInt(l.from)}–${fmtInt(INT_LEVELS[i + 1].from)}` : `oltre ${fmtInt(l.from)}`, color: intColor(l.from + 0.01) }))} />
                    </div>
                    <div className="sm:col-span-2">
                      <b className="text-ink">Grafico</b>: andamento dell'INT dall'inizio alla fine della partita. Le fasce colorate sono i momenti in campo, le linee tratteggiate l'inizio di ogni periodo.
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
