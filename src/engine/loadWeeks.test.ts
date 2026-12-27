import { describe, expect, it } from 'vitest';
import { athleteWeeks, monotonyZone, strainChange, teamWeeks, type LoadEntry } from './load';

const e = (athlete: string, date: string, rpe: number | null, minutes = 90): LoadEntry<string> => ({ athlete, date, rpe, minutes });
// settimana dal lunedì 7/12/2026
const week = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];

describe('settimane: monotonia e strain', () => {
  it('5 sedute uguali + 2 giorni di riposo (0): monotonia ≈ 1,46, strain = TL × monotonia', () => {
    const [w] = athleteWeeks(week.map((d) => e('a', d, 4.5)), 'a', '2026-12-13');
    expect(w.week).toBe('2026-12-07');
    expect(w.days).toEqual([405, 405, 405, 405, 405, 0, 0]);
    expect(w.total).toBe(2025);
    expect(w.complete).toBe(true);
    expect(w.monotony).toBeCloseTo(1.464, 3);
    expect(w.strain).toBeCloseTo(2025 * w.monotony!, 6);
    expect(monotonyZone(w.monotony)).toBe('ok');
  });

  it('giorno senza dati in mezzo = riposo; settimana più varia → monotonia più bassa', () => {
    const entries = [e('a', '2026-12-07', 4, 60), e('a', '2026-12-09', 7, 100), e('a', '2026-12-11', 3, 45)];
    const [w] = athleteWeeks(entries, 'a', '2026-12-13');
    expect(w.days).toEqual([240, 0, 700, 0, 135, 0, 0]);
    expect(w.sessions).toBe(3);
    expect(w.monotony!).toBeLessThan(1);
  });

  it('allenamento tutti i giorni quasi uguale: monotonia alta', () => {
    const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
    const [w] = athleteWeeks(days.map((d, i) => e('a', d, 5, i % 2 ? 90 : 80)), 'a', '2026-12-13');
    expect(monotonyZone(w.monotony)).toBe('high');
  });

  it('tutti i giorni identici (nessun riposo): monotonia al massimo', () => {
    const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
    const [w] = athleteWeeks(days.map((d) => e('a', d, 5)), 'a', '2026-12-13');
    expect(w.flat).toBe(true);
    expect(w.monotony).toBeNull();
    const [r] = athleteWeeks(week.map((d) => e('a', d, 5)), 'a', '2026-12-13');
    expect(r.flat).toBe(false);
  });

  it('due sedute nello stesso giorno si sommano', () => {
    const [w] = athleteWeeks([e('a', '2026-12-07', 4, 60), e('a', '2026-12-07', 6, 30)], 'a', '2026-12-13');
    expect(w.days[0]).toBe(420);
  });

  it('RPE mancante: monotonia non calcolata, segnalato', () => {
    const [w] = athleteWeeks([...week.slice(0, 4).map((d) => e('a', d, 4.5)), e('a', week[4], null)], 'a', '2026-12-13');
    expect(w.missing).toBe(1);
    expect(w.monotony).toBeNull();
    expect(w.strain).toBeNull();
    expect(w.total).toBe(1620);
  });

  it('settimana in corso: solo i giorni fino a oggi', () => {
    const [w] = athleteWeeks([e('a', '2026-12-07', 4.5), e('a', '2026-12-08', 4.5)], 'a', '2026-12-09');
    expect(w.complete).toBe(false);
    expect(w.counted).toBe(3);
    expect(w.days).toEqual([405, 405, 0, null, null, null, null]);
    expect(w.monotony).not.toBeNull();
  });

  it('squadra: media di chi ha risposto, un RPE dimenticato non blocca la settimana', () => {
    const entries = [...week.map((d) => e('a', d, 4)), ...week.map((d, i) => e('b', d, i === 2 ? null : 6))];
    const [w] = teamWeeks(entries, '2026-12-13');
    expect(w.days).toEqual([450, 450, 360, 450, 450, 0, 0]);
    expect(w.monotony).not.toBeNull();
  });

  it('settimane consecutive anche vuote; strain rispetto alle 4 precedenti', () => {
    const mk = (mon: string, rpe: number) => [0, 1, 2, 3, 4].map((k) => e('a', new Date(Date.parse(`${mon}T00:00:00Z`) + k * 864e5).toISOString().slice(0, 10), rpe));
    const entries = [...mk('2026-11-09', 4), ...mk('2026-11-16', 4), ...mk('2026-11-23', 4), ...mk('2026-11-30', 4), ...mk('2026-12-07', 5)];
    const ws = athleteWeeks(entries, 'a', '2026-12-13');
    expect(ws.map((w) => w.week)).toEqual(['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07']);
    expect(strainChange(ws, 4)).toBeCloseTo(0.25, 6);
    expect(strainChange(ws, 1)).toBeNull();
    const gap = athleteWeeks([...mk('2026-11-09', 4), ...mk('2026-11-23', 4)], 'a', '2026-11-29');
    expect(gap.map((w) => [w.week, w.total, w.monotony])).toEqual([
      ['2026-11-09', 1800, gap[0].monotony],
      ['2026-11-16', 0, null],
      ['2026-11-23', 1800, gap[2].monotony],
    ]);
  });
});
