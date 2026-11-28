/**
 * Simulazione di partite intere: il cronometro e i minuti devono tornare esatti
 * qualunque sia la frequenza di aggiornamento (schermo, salvataggio ogni 20 s, app chiusa e riaperta).
 */
import { describe, expect, it } from 'vitest';
import type { Role } from '@/db/types';
import { GAME } from '@/config';
import { adjustClock, createLive, normalizeLive, periodOver, settle, substitute, toggleClock, type LiveState } from './liveModel';

const SEC = 1000;
const MIN = 60 * SEC;
const T0 = 1_700_000_000_000;
const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const roles = Object.fromEntries(ids.map((id) => [id, (['PG', 'SG', 'SF', 'PF', 'C'] as Role[])[id % 5]])) as Record<number, Role>;
const fresh = () => createLive({ teamId: 1, gameId: 1, opponent: 'Test', home: true, called: ids, starters: [1, 2, 3, 4, 5], roles, now: T0 });

/** generatore pseudo-casuale ripetibile */
const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

type Action = { at: number; kind: 'toggle' | 'sub' | 'adjust' | 'reload' };

/** Gioca un copione di azioni; tra un'azione e l'altra "aggiorna lo schermo" a passi irregolari. */
function play(script: Action[], tick: () => number, endAt: number) {
  let s: LiveState = fresh();
  let t = T0;
  // riferimento: minuti giocati calcolati a parte, solo dagli intervalli con cronometro in corso
  const onCourt = new Set([1, 2, 3, 4, 5]);
  const ref: Record<number, number> = Object.fromEntries(ids.map((id) => [id, 0]));
  let refGame = 0;
  const advance = (to: number) => {
    while (t < to) {
      const step = Math.min(to - t, tick());
      const before = settle(s, t);
      const after = settle(s, t + step);
      // minuti di gioco trascorsi in questo passo secondo il cronometro
      const game = before.remainingMs - after.remainingMs;
      if (game > 0) {
        refGame += game;
        for (const id of onCourt) ref[id] += game;
      }
      t += step;
      // a volte si assesta e salva (come il salvataggio ogni 20 s), a volte solo si "disegna"
      if (tick() > 0.4 * SEC) s = after;
    }
  };
  const r = rng(7);
  for (const a of script) {
    advance(a.at);
    if (a.kind === 'toggle') s = toggleClock(s, t);
    if (a.kind === 'adjust') s = adjustClock(s, r() > 0.5 ? 5 * SEC : -5 * SEC, t);
    if (a.kind === 'reload') s = normalizeLive(JSON.parse(JSON.stringify(settle(s, t))) as LiveState);
    if (a.kind === 'sub') {
      const on = [...onCourt];
      const off = ids.filter((id) => !onCourt.has(id));
      const n = 1 + Math.floor(r() * 2);
      const outs = on.sort(() => r() - 0.5).slice(0, n);
      const ins = off.sort(() => r() - 0.5).slice(0, n);
      s = substitute(s, outs, ins, roles, t);
      outs.forEach((id) => onCourt.delete(id));
      ins.forEach((id) => onCourt.add(id));
    }
  }
  advance(endAt);
  return { s: settle(s, t), ref, refGame };
}

/** Copione: 4 quarti con interruzioni, cambi a cronometro fermo e in corso, correzioni e riaperture. */
function script(seed: number): { actions: Action[]; end: number } {
  const r = rng(seed);
  const actions: Action[] = [];
  let at = T0 + 30 * SEC;
  for (let q = 0; q < 4; q++) {
    actions.push({ at, kind: 'toggle' }); // start
    // 10' di gioco con 6-10 interruzioni
    let game = 0;
    while (game < 9.5 * MIN - SEC) {
      const run = Math.min(Math.round((20 + r() * 80) * SEC), 9.5 * MIN - game);
      game += run;
      at += run;
      actions.push({ at, kind: 'toggle' }); // stop
      at += Math.round((5 + r() * 60) * SEC);
      if (r() > 0.4) actions.push({ at, kind: 'sub' });
      if (r() > 0.85) actions.push({ at, kind: 'reload' });
      at += SEC;
      actions.push({ at, kind: 'toggle' }); // ripresa
      if (r() > 0.8) actions.push({ at: at + 3 * SEC, kind: 'sub' }); // cambio a cronometro in corso
    }
    at += 3 * MIN; // il periodo finisce da solo a 00:00, poi intervallo
    actions.push({ at, kind: 'reload' });
    at += (q === 1 ? 10 : 2) * MIN;
  }
  return { actions, end: at };
}

describe('simulazione di partite intere', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`partita ${seed}: 4 quarti esatti, minuti coerenti, nessun tempo negativo`, () => {
      const { actions, end } = script(seed);
      const tick = rng(seed * 31);
      const { s, ref, refGame } = play(actions, () => (0.2 + tick() * 25) * SEC, end);
      // il cronometro ha contato esattamente 4 × 10'
      expect(refGame).toBe(GAME.quarters * GAME.quarterMs);
      expect(s.period).toBe(GAME.quarters - 1);
      expect(s.remainingMs).toBe(0);
      expect(periodOver(s)).toBe(true);
      // minuti dei giocatori uguali al riferimento, in campo sempre in 5
      const total = ids.reduce((t, id) => t + s.players[id].playedMs, 0);
      expect(total).toBe(5 * GAME.quarters * GAME.quarterMs);
      for (const id of ids) {
        expect(s.players[id].playedMs).toBe(ref[id]);
        expect(s.players[id].playedMs).toBeGreaterThanOrEqual(0);
        expect(s.players[id].acute).toBeGreaterThanOrEqual(0);
        expect(s.players[id].acute).toBeLessThanOrEqual(1);
      }
      expect(Object.values(s.players).filter((p) => p.onCourt)).toHaveLength(5);
      expect(s.events.filter((e) => e.type === 'period_end')).toHaveLength(4);
    });
  }

  it('il risultato non dipende da quanto spesso si aggiorna lo schermo', () => {
    const { actions, end } = script(9);
    const a = play(actions, () => 0.25 * SEC, end).s;
    const b = play(actions, () => 20 * SEC, end).s;
    const c = play(actions, () => 7 * MIN, end).s; // app in background a lungo
    for (const id of ids) {
      expect(b.players[id].playedMs).toBe(a.players[id].playedMs);
      expect(c.players[id].playedMs).toBe(a.players[id].playedMs);
      expect(b.players[id].acute).toBeCloseTo(a.players[id].acute, 9);
      expect(c.players[id].acute).toBeCloseTo(a.players[id].acute, 9);
    }
    expect(b.remainingMs).toBe(a.remainingMs);
    expect(c.remainingMs).toBe(a.remainingMs);
  });

  it('supplementari: dopo Q4 un OT da 5 minuti esatti', () => {
    const { actions, end } = script(4);
    let { s } = play(actions, () => 10 * SEC, end);
    s = toggleClock(s, end + MIN);
    expect(s.period).toBe(4);
    s = settle(s, end + MIN + 6 * MIN);
    expect(s.remainingMs).toBe(0);
    expect(s.running).toBe(false);
    const total = ids.reduce((t, id) => t + s.players[id].playedMs, 0);
    expect(total).toBe(5 * (GAME.quarters * GAME.quarterMs + GAME.overtimeMs));
  });

  it('correzioni ±5 s: avanti e indietro tornano al punto di partenza', () => {
    let s = toggleClock(fresh(), T0);
    s = toggleClock(s, T0 + 2 * MIN); // stop a 08:00
    const before = settle(s, T0 + 3 * MIN);
    let x = adjustClock(before, 5 * SEC, T0 + 3 * MIN);
    x = adjustClock(x, 5 * SEC, T0 + 3 * MIN);
    expect(x.remainingMs).toBe(before.remainingMs - 10 * SEC);
    expect(x.players[1].playedMs).toBe(before.players[1].playedMs + 10 * SEC);
    x = adjustClock(x, -5 * SEC, T0 + 3 * MIN);
    x = adjustClock(x, -5 * SEC, T0 + 3 * MIN);
    expect(x.remainingMs).toBe(before.remainingMs);
    expect(x.players[1].playedMs).toBe(before.players[1].playedMs);
    expect(x.players[1].acute).toBeCloseTo(before.players[1].acute, 9);
    // mai oltre la durata del periodo né sotto zero
    const top = adjustClock(x, -20 * MIN, T0 + 3 * MIN);
    expect(top.remainingMs).toBe(GAME.quarterMs);
    expect(top.players[1].playedMs).toBe(0);
    const bottom = adjustClock(x, 20 * MIN, T0 + 3 * MIN);
    expect(bottom.remainingMs).toBe(0);
  });

  it('app chiusa a cronometro in corso: alla riapertura il tempo trascorso è contato', () => {
    let s = toggleClock(fresh(), T0);
    const saved = JSON.stringify(settle(s, T0 + 2 * MIN)); // ultimo salvataggio
    s = normalizeLive(JSON.parse(saved) as LiveState);
    const back = settle(s, T0 + 5 * MIN); // riaperta 3' dopo
    expect(back.remainingMs).toBe(5 * MIN);
    expect(back.players[1].playedMs).toBe(5 * MIN);
    // riaperta dopo la fine del periodo: si ferma a 00:00, non va in negativo
    const late = settle(s, T0 + 30 * MIN);
    expect(late.remainingMs).toBe(0);
    expect(late.players[1].playedMs).toBe(10 * MIN);
    expect(late.running).toBe(false);
  });
});
