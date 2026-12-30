import { describe, expect, it } from 'vitest';
import type { ScheduleEvent } from '@/db/types';
import { parseReceipts, receiptRows } from './pushReceipts';

const ev = (id: number, date: string, end: string, rpe = true): ScheduleEvent => ({
  id, teamId: 1, week: '2026-12-14', date, start: '19:30', end, group: 'U17 TEST', kind: rpe ? 'tecnico' : 'palestra', venue: '', detail: '', minutes: 90, rpe, createdAt: 0, updatedAt: 0,
});
const t = (iso: string) => new Date(iso).getTime();

describe('receiptRows', () => {
  const since = t('2026-12-14T00:00:00');
  const now = t('2026-12-17T12:00:00');
  const events = [ev(1, '2026-12-14', '18:00'), ev(2, '2026-12-15', '20:00'), ev(3, '2026-12-16', '21:00'), ev(4, '2026-12-16', '18:30', false), ev(5, '2026-12-18', '20:00')];

  it('in orario, in ritardo, non arrivata; solo allenamenti con RPE già finiti, dal più recente', () => {
    const receipts = parseReceipts([
      { at: t('2026-12-16T21:00:20'), tag: 'rpe-3', title: "Manda l'RPE" },
      { at: t('2026-12-15T20:22:00'), tag: 'rpe-2', title: "Manda l'RPE" },
      { at: t('2026-12-15T10:00:00'), tag: 'courtlab-test', title: 'Courtlab' },
    ]);
    const rows = receiptRows(events, receipts, since, now);
    expect(rows.map((r) => [r.event.id, r.state, r.delayMin])).toEqual([
      [3, 'ok', 0],
      [2, 'late', 22],
      [1, 'missing', null],
    ]);
  });

  it('prima del registro o appena finito: non si sa ancora', () => {
    const rows = receiptRows(events, [], t('2026-12-15T12:00:00'), t('2026-12-16T21:01:00'));
    expect(rows.map((r) => [r.event.id, r.state])).toEqual([
      [3, 'unknown'],
      [2, 'missing'],
      [1, 'unknown'],
    ]);
  });

  it('errore del telefono riportato; dati non validi ignorati', () => {
    const receipts = parseReceipts([{ at: t('2026-12-16T21:00:20'), tag: 'rpe-3', title: 'x', error: 'boom' }, null, { tag: 'rpe-2' }, 'x']);
    expect(receipts).toHaveLength(1);
    expect(receiptRows(events, receipts, since, now)[0].error).toBe('boom');
    expect(parseReceipts('nope')).toEqual([]);
  });

  it('stato del server: invii, conferma, nessun invio; senza database aggiornato niente', () => {
    const sent = [
      { event: '3', first: t('2026-12-16T21:00:10'), last: t('2026-12-16T21:07:10'), attempts: 3, acked: null },
      { event: '2', first: t('2026-12-15T20:00:10'), last: t('2026-12-15T20:00:10'), attempts: 1, acked: t('2026-12-15T20:00:12') },
    ];
    const rows = receiptRows(events, [], since, now, 5, sent);
    expect(rows.map((r) => [r.event.id, r.server?.attempts ?? r.server])).toEqual([
      [3, 3],
      [2, 1],
      [1, null],
    ]);
    expect(receiptRows(events, [], since, now)[0]).not.toHaveProperty('server');
  });
});

