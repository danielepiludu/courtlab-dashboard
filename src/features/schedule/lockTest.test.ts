import { describe, expect, it } from 'vitest';
import { lockTestResult } from './lockTest';

const due = new Date('2026-12-31T11:00:00').getTime();
const t = { id: 'test-1', due };
const rec = (at: number, tag = 'rpe-test-1') => ({ at, tag, title: 'x' });
const min = 60_000;

describe('prova a schermo spento', () => {
  it('puntuale, in ritardo (arrivata allo sblocco), in attesa, non arrivata', () => {
    expect(lockTestResult(t, [rec(due + 20_000)], [], due + 5 * min)).toEqual({ k: 'on-time', at: due + 20_000 });
    expect(lockTestResult(t, [rec(due + 14 * min), rec(due + 20 * min)], [], due + 30 * min)).toEqual({ k: 'late', at: due + 14 * min, min: 14 });
    expect(lockTestResult(t, [rec(due + 10_000, 'rpe-7')], [], due + min)).toEqual({ k: 'waiting' });
    const sent = { event: 'test-1', first: due + 15_000, last: due + 7 * min, attempts: 3, acked: null };
    expect(lockTestResult(t, [], [sent], due + 10 * min)).toEqual({ k: 'missing', sent });
    expect(lockTestResult(t, [], [], due + 10 * min)).toEqual({ k: 'missing', sent: null });
    expect(lockTestResult(t, [], undefined, due + 10 * min)).toEqual({ k: 'missing', sent: undefined });
  });
});
