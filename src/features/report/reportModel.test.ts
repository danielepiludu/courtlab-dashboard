import { describe, expect, it } from 'vitest';
import type { GameReport, Role } from '@/db/types';
import { addScore, adjustClock, createLive, settle, substitute, toggleClock, type LiveState } from '@/features/live/liveModel';
import { summarize } from './reportModel';

const MIN = 60_000;
const T0 = 1_700_000_000_000;
const roles: Record<number, Role> = { 1: 'PG', 2: 'SG', 3: 'SF', 4: 'PF', 5: 'C', 6: 'PG', 7: 'C' };
const snap = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, name: `G${id}`, number: String(id), role: roles[id] }));

function game(): GameReport {
  let s = createLive({ teamId: 1, gameId: 9, opponent: 'Avv', home: true, called: [1, 2, 3, 4, 5, 6, 7], starters: [1, 2, 3, 4, 5], roles, now: T0 });
  s = toggleClock(s, T0);
  s = addScore(s, 'us', 3, T0 + MIN);
  s = substitute(s, [5], [7], roles, T0 + 4 * MIN);
  s = addScore(s, 'them', 2, T0 + 5 * MIN);
  s = settle(s, T0 + 10 * MIN); // fine Q1
  const end = T0 + 11 * MIN;
  return { gameId: 9, teamId: 1, finishedAt: end, players: snap, live: { ...settle(s, end), running: false } };
}

describe('resoconto della partita', () => {
  const r = summarize(game());
  it('quarti delineati: inizio e fine di ogni periodo (la pausa resta fuori)', () => {
    expect(r.periodSpans).toEqual([{ label: 'Q1', from: 0, to: 10 * MIN }]);
    expect(r.durationMs - r.periodSpans[0].to).toBe(MIN);
  });
  it('punteggio ed esito', () => {
    expect([r.us, r.them, r.outcome]).toEqual([3, 2, 'W']);
    expect(r.periods).toBe(1);
    expect(r.overtimes).toBe(0);
    expect(r.durationMs).toBe(11 * MIN);
  });
  it('minuti, ingressi e titolari', () => {
    const p1 = r.players.find((p) => p.id === 1)!;
    const p5 = r.players.find((p) => p.id === 5)!;
    const p7 = r.players.find((p) => p.id === 7)!;
    const p6 = r.players.find((p) => p.id === 6)!;
    expect(p1.playedMs).toBe(10 * MIN);
    expect(p5.playedMs).toBe(4 * MIN);
    expect(p7.playedMs).toBe(6 * MIN);
    expect([p1.entries, p5.entries, p7.entries, p6.entries]).toEqual([1, 1, 1, 0]);
    expect(p1.starter && p5.starter).toBe(true);
    expect(p7.starter || p6.starter).toBe(false);
  });
  it('ordinati per minuti giocati', () => {
    expect(r.players[0].playedMs).toBeGreaterThanOrEqual(r.players[1].playedMs);
    expect(r.players[r.players.length - 1].playedMs).toBe(0);
  });
  it('carico, INT in campo, di picco e serie per il grafico', () => {
    const p1 = r.players.find((p) => p.id === 1)!;
    const p6 = r.players.find((p) => p.id === 6)!;
    expect(p1.intPeak).toBeCloseTo(0.67, 2); // 10′ continui
    expect(p1.load).toBeCloseTo(15, 0); // 10′ di fila ≈ 15 su 100
    expect(p1.intOnCourt).toBeCloseTo(0.36, 2);
    expect(p1.intOnCourt).toBeLessThan(p1.intPeak);
    expect(p6.intPeak).toBe(0);
    expect(p6.load).toBe(0);
    expect(p6.intOnCourt).toBeNaN();
    expect(p1.series[0]).toEqual({ t: 0, v: 0, on: true });
    expect(p1.series[p1.series.length - 1].t).toBe(11 * MIN);
    expect(p1.series.every((x) => x.v >= 0 && x.v <= 1)).toBe(true);
  });
  it('migliori della partita', () => {
    expect(r.leaders.minutes?.playedMs).toBe(10 * MIN);
    expect(r.leaders.peak?.intPeak).toBeGreaterThan(0.6);
    expect(r.leaders.load?.id).toBe(1);
  });
  it('partita terminata senza mai premere Start: tutto a zero', () => {
    const s = createLive({ teamId: 1, gameId: 9, opponent: 'Avv', home: true, called: [1, 2, 3, 4, 5, 6, 7], starters: [1, 2, 3, 4, 5], roles, now: T0 });
    const e = summarize({ gameId: 9, teamId: 1, finishedAt: T0 + MIN, players: snap, live: s });
    expect(e.started).toBe(false);
    expect(e.players.every((p) => p.load === 0 && p.playedMs === 0 && p.series.length === 0)).toBe(true);
  });
});

describe('carico della partita (0–100)', () => {
  /**
   * Partita intera (4 quarti da 10′, pause 2′, 10′, 2′). Stessi 10′ giocati in modi diversi:
   * 1 = 10′ di fila (Q1) · 2 = 5′ + 5′ (Q1 e Q3) · 3 = 4 × 2,5′ (uno per quarto) · 4 = tutti i 40′.
   */
  function fullGame(): { s: LiveState; end: number } {
    const called = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const r: Record<number, Role> = Object.fromEntries(called.map((id) => [id, 'SF' as Role]));
    let s = createLive({ teamId: 1, gameId: 9, opponent: 'Avv', home: true, called, starters: [1, 2, 3, 4, 5], roles: r, now: T0 });
    let t = T0;
    const at = (m: number) => t + m * MIN;
    const quarter = (subs: [number, number[], number[]][]) => {
      s = toggleClock(s, t); // avvio del quarto
      for (const [m, out, inn] of subs) s = substitute(s, out, inn, r, at(m));
      s = settle(s, at(10));
    };
    quarter([[2.5, [3], [6]], [5, [2], [7]], [10, [], []]]);
    s = substitute(s, [1, 6], [8, 3], r, at(10.5)); // pausa: esce 1 (10′ di fila), 3 rientra
    t = at(12);
    quarter([[2.5, [3], [9]]]);
    s = substitute(s, [7], [2], r, at(10.5));
    t = at(20);
    quarter([[5, [2], [7]], [7.5, [9], [3]], [10, [], []]]);
    s = substitute(s, [3], [10], r, at(10.5));
    t = at(12);
    quarter([[7.5, [10], [3]]]);
    return { s, end: at(10) };
  }
  const { s, end } = fullGame();
  const rep = summarize({ gameId: 9, teamId: 1, finishedAt: end, players: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => ({ id, name: `G${id}`, number: String(id), role: 'SF' as Role })), live: { ...s, running: false } });
  const P = (id: number) => rep.players.find((p) => p.id === id)!;
  it('a parità di minuti il carico è più alto se giocati di fila', () => {
    expect([P(1).playedMs, P(2).playedMs, P(3).playedMs]).toEqual([10 * MIN, 10 * MIN, 10 * MIN]);
    expect(P(1).load).toBeCloseTo(15, 0);
    expect(P(2).load).toBeCloseTo(8, 0);
    expect(P(3).load).toBeCloseTo(5, 0);
    expect(P(1).intOnCourt).toBeGreaterThan(P(2).intOnCourt);
    expect(P(2).intOnCourt).toBeGreaterThan(P(3).intOnCourt);
  });
  it('100 = tutti i 40′ senza mai uscire', () => {
    expect(P(4).playedMs).toBe(40 * MIN);
    expect(P(4).load).toBeCloseTo(100, 0);
  });
  it('a cronometro fermo il carico non cresce; ±5 s si annullano', () => {
    let x = createLive({ teamId: 1, gameId: 9, opponent: 'Avv', home: true, called: [1, 2, 3, 4, 5], starters: [1, 2, 3, 4, 5], roles, now: T0 });
    x = toggleClock(x, T0);
    x = toggleClock(x, T0 + 3 * MIN); // stop
    const l0 = settle(x, T0 + 3 * MIN).players[1].load!;
    expect(settle(x, T0 + 6 * MIN).players[1].load).toBe(l0);
    const back = adjustClock(adjustClock(x, 5000, T0 + 6 * MIN), -5000, T0 + 6 * MIN);
    expect(back.players[1].load).toBeCloseTo(l0, 6);
    expect(adjustClock(x, 5000, T0 + 6 * MIN).players[1].load).toBeGreaterThan(l0);
  });
  it('resoconti salvati prima del carico: ricostruito dai campioni', () => {
    const players = Object.fromEntries(Object.entries(s.players).map(([k, p]) => [k, { ...p, load: undefined }]));
    const old = summarize({ gameId: 9, teamId: 1, finishedAt: end, players: rep.players, live: { ...s, players, loadTracked: undefined, running: false } });
    for (const id of [1, 2, 3, 4]) expect(Math.abs(old.players.find((p) => p.id === id)!.load - P(id).load)).toBeLessThan(2); // campioni ogni 30 s: errore entro 2 punti su 100
  });
});
