/**
 * Riepilogo di una partita conclusa, calcolato dal resoconto salvato (funzioni pure).
 */
import type { GameReport, ReportPlayer } from '@/db/types';
import { GAME } from '@/config';
import { referenceLoad } from '@/engine/int';
import { intNow, normalizeLive, periodLabel, playerLoadAt, type LiveState } from '@/features/live/liveModel';

export interface SeriesPoint {
  /** ms dall'inizio della partita (prima pressione di Start) */
  t: number;
  /** INT 0–1 */
  v: number;
  on: boolean;
}

export interface PlayerSummary extends ReportPlayer {
  playedMs: number;
  entries: number;
  starter: boolean;
  /**
   * Carico della partita 0–100: minuti in campo pesati per l'INT del momento.
   * 100 = tutti i quarti interi senza mai uscire. NaN se non calcolabile.
   */
  load: number;
  /** INT medio mentre era in campo (cronometro in corso); NaN se non è entrato o non calcolabile */
  intOnCourt: number;
  intPeak: number;
  intEnd: number;
  series: SeriesPoint[];
}

export type Outcome = 'W' | 'L' | 'D';

export interface ReportSummary {
  us: number;
  them: number;
  outcome: Outcome;
  started: boolean;
  periods: number;
  overtimes: number;
  /** durata reale dalla prima pressione di Start alla fine */
  durationMs: number;
  periodMarks: { t: number; label: string }[];
  /** quarti e supplementari: inizio e fine (ms dall'inizio); tra la fine di uno e l'inizio del successivo c'è la pausa */
  periodSpans: { label: string; from: number; to: number }[];
  players: PlayerSummary[];
  leaders: { minutes?: PlayerSummary; load?: PlayerSummary; peak?: PlayerSummary; entries?: PlayerSummary };
}

/** Intervalli [da, a] con il cronometro in corso, ricostruiti dagli eventi. */
export function runningIntervals(s: LiveState, end: number): [number, number][] {
  const out: [number, number][] = [];
  let from: number | null = null;
  for (const e of [...s.events].sort((a, b) => a.t - b.t)) {
    if ((e.type === 'start' || e.type === 'period_start') && from == null) from = e.t;
    else if ((e.type === 'stop' || e.type === 'period_end') && from != null) {
      out.push([from, e.t]);
      from = null;
    }
  }
  if (from != null && s.running) out.push([from, end]);
  return out;
}
const overlap = (iv: [number, number][], a: number, b: number) => iv.reduce((t, [x, y]) => t + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);

/**
 * Carico (INT·ms) di una partita salvata da una versione precedente: dai campioni ogni 30 s,
 * contando solo i momenti in campo con il cronometro in corso.
 */
function loadFromSamples(points: { t: number; v: number; on: boolean }[], running: [number, number][]): number {
  let load = 0;
  for (let k = 0; k < points.length - 1; k++) {
    const a = points[k];
    const b = points[k + 1];
    if (a.on) load += overlap(running, a.t, b.t) * ((a.v + b.v) / 2);
  }
  return load;
}

export function summarize(r: GameReport): ReportSummary {
  const s = normalizeLive(r.live); // resoconti salvati da versioni precedenti
  const start = s.startedAt ?? r.finishedAt;
  const end = Math.max(start, r.finishedAt);
  const starters = new Set<number>();
  for (const id of s.called) {
    // titolari: hanno più ingressi di quelli avvenuti con un cambio (il primo è il quintetto iniziale)
    const subIns = s.events.filter((e) => e.type === 'sub' && e.in.includes(id)).length;
    if ((s.players[id]?.entries ?? 0) > subIns) starters.add(id);
  }

  const ref = referenceLoad(GAME.quarterMs, GAME.quarters);
  const running = s.loadTracked ? [] : runningIntervals(s, end);
  const players: PlayerSummary[] = r.players.map((rp) => {
    const p = s.players[rp.id];
    const series: SeriesPoint[] = s.samples.map((x) => ({ t: x.t - start, v: x.v[rp.id] ?? 0, on: x.on.includes(rp.id) }));
    const intEnd = s.started ? intNow(s, rp.id, end) : 0;
    if (s.started && (!series.length || series[series.length - 1].t < end - start)) series.push({ t: end - start, v: intEnd, on: !!p?.onCourt });
    const values = series.map((x) => x.v);
    const playedMs = p?.playedMs ?? 0;
    // carico registrato in partita; per i resoconti precedenti si ricostruisce dai campioni (se ci sono)
    let loadMs = Number.NaN;
    if (!s.started || !p) loadMs = 0;
    else if (s.loadTracked) loadMs = playerLoadAt(p, s, Math.max(end, s.settledAt));
    else if (s.samples.length) loadMs = loadFromSamples(s.samples.map((x) => ({ t: x.t, v: x.v[rp.id] ?? 0, on: x.on.includes(rp.id) })).concat({ t: end, v: intEnd, on: !!p.onCourt }), running);
    return {
      ...rp,
      playedMs,
      entries: p?.entries ?? 0,
      starter: starters.has(rp.id),
      load: (100 * loadMs) / ref,
      intOnCourt: playedMs > 0 && Number.isFinite(loadMs) ? Math.min(1, loadMs / playedMs) : Number.NaN,
      intPeak: Math.max(p?.peak ?? 0, ...values, 0),
      intEnd,
      series,
    };
  });
  players.sort((a, b) => b.playedMs - a.playedMs || Number(a.number || 999) - Number(b.number || 999));

  const best = (key: 'playedMs' | 'load' | 'intPeak' | 'entries') => players.filter((p) => p[key] > 0).sort((a, b) => b[key] - a[key])[0];
  const periodMarks = s.events.filter((e) => e.type === 'period_start').map((e) => ({ t: e.t - start, label: periodLabel((e as { period: number }).period) }));
  const starts = s.events.filter((e): e is Extract<typeof e, { type: 'period_start' }> => e.type === 'period_start');
  const periodSpans = starts.map((e, i) => {
    const endEv = s.events.find((x) => x.type === 'period_end' && (x as { period: number }).period === e.period && x.t >= e.t);
    const next = starts[i + 1]?.t ?? end;
    return { label: periodLabel(e.period), from: e.t - start, to: Math.min(endEv?.t ?? next, next) - start };
  });

  return {
    us: s.us,
    them: s.them,
    outcome: s.us > s.them ? 'W' : s.us < s.them ? 'L' : 'D',
    started: s.started,
    periods: s.period + 1,
    overtimes: Math.max(0, s.period + 1 - GAME.quarters),
    durationMs: end - start,
    periodMarks,
    periodSpans,
    players,
    leaders: { minutes: best('playedMs'), load: best('load'), peak: best('intPeak'), entries: best('entries') },
  };
}
