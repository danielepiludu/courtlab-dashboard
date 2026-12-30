import { describe, expect, it } from 'vitest';
import type { ScheduleEvent } from '@/db/types';
import { missingOnServer } from './pushCheck';

const ev = (id: number, date: string, end: string, extra: Partial<ScheduleEvent> = {}): ScheduleEvent => ({
  id, teamId: 1, week: '2026-12-28', date, start: '17:00', end, group: 'U17 TEST', kind: 'tecnico', venue: '', detail: '', minutes: 90, rpe: true, createdAt: 0, updatedAt: 0, ...extra,
});
const at = new Date('2026-12-30T18:00:00').getTime();

describe('allenamenti non arrivati sul server', () => {
  it('solo quelli con RPE, non gestiti, da notificare (finiti da meno di 45 minuti o in arrivo)', () => {
    const events = [
      ev(1, '2026-12-30', '19:30'), // in arrivo, manca
      ev(2, '2026-12-30', '19:30'), // in arrivo, c'è
      ev(3, '2026-12-30', '17:30'), // finito 30 min fa, manca
      ev(4, '2026-12-30', '16:00'), // finito 2 ore fa: non serve più
      ev(5, '2026-12-31', '19:30', { rpe: false }), // palestra
      ev(6, '2026-12-31', '19:30', { done: true }), // già gestito
      ev(7, '2027-01-20', '19:30'), // oltre 13 giorni
      ev(8, '2027-01-12', '19:30'), // entro 13 giorni, manca
    ];
    expect(missingOnServer(events, ['2'], at).map((e) => e.id)).toEqual([3, 1, 8]);
    expect(missingOnServer(events, ['1', '2', '3', '8'], at)).toEqual([]);
  });
});
