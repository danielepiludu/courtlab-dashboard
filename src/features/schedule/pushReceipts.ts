import type { ScheduleEvent } from '@/db/types';

/** Notifica ricevuta dal telefono (registrata dal service worker). */
export interface PushReceipt {
  at: number;
  tag: string;
  title: string;
  error?: string;
}

export type ReceiptState = 'ok' | 'late' | 'missing' | 'unknown';

export interface ReceiptRow {
  event: ScheduleEvent;
  endsAt: number;
  receivedAt: number | null;
  /** minuti tra la fine dell'allenamento e l'arrivo sul telefono */
  delayMin: number | null;
  state: ReceiptState;
  error: string;
}

/** oltre questo ritardo la notifica è "in ritardo" */
export const LATE_MIN = 5;
/** il server manda la notifica entro mezz'ora dalla fine: prima di allora "non arrivata" non è ancora certo */
const GRACE_MS = 2 * 60_000;

const endTime = (e: Pick<ScheduleEvent, 'date' | 'end'>) => new Date(`${e.date}T${e.end}:00`).getTime();

export function parseReceipts(raw: unknown): PushReceipt[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is PushReceipt => !!r && typeof r === 'object' && typeof (r as PushReceipt).at === 'number' && typeof (r as PushReceipt).tag === 'string')
    .map((r) => ({ at: r.at, tag: r.tag, title: typeof r.title === 'string' ? r.title : '', ...(r.error ? { error: String(r.error) } : {}) }));
}

/**
 * Ultimi allenamenti con l'RPE finiti e, per ciascuno, se e quando la notifica è arrivata sul telefono.
 * `since`: da quando il telefono tiene il registro (prima non si sa).
 */
export function receiptRows(events: ScheduleEvent[], receipts: PushReceipt[], since: number, at = Date.now(), max = 5): ReceiptRow[] {
  return events
    .filter((e) => e.rpe && e.id != null && endTime(e) <= at && at - endTime(e) < 7 * 86_400_000)
    .sort((a, b) => endTime(b) - endTime(a))
    .slice(0, max)
    .map((event) => {
      const endsAt = endTime(event);
      const mine = receipts.filter((r) => r.tag === `rpe-${event.id}` && r.at >= endsAt - 60_000).sort((a, b) => a.at - b.at)[0];
      const receivedAt = mine?.at ?? null;
      const delayMin = receivedAt == null ? null : Math.max(0, Math.round((receivedAt - endsAt) / 60_000));
      let state: ReceiptState;
      if (receivedAt != null) state = delayMin! > LATE_MIN ? 'late' : 'ok';
      else if (endsAt < since || at - endsAt < GRACE_MS) state = 'unknown';
      else state = 'missing';
      return { event, endsAt, receivedAt, delayMin, state, error: mine?.error ?? '' };
    });
}
