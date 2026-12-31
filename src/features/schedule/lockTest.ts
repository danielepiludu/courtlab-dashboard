import type { LockTest, ServerSend } from '@/cloud/push';
import type { PushReceipt } from './pushReceipts';

/** il server controlla ogni 30 secondi: entro questo margine dall'ora prevista la notifica è puntuale */
export const ON_TIME_MS = 90_000;

export type LockTestResult =
  | { k: 'waiting' } // non è ancora l'ora
  | { k: 'on-time'; at: number }
  | { k: 'late'; at: number; min: number }
  | { k: 'missing'; sent: ServerSend | null | undefined };

/** Esito della prova a schermo spento: dal registro del telefono e da quello del server. */
export function lockTestResult(t: LockTest, receipts: PushReceipt[], sent: ServerSend[] | undefined, now = Date.now()): LockTestResult {
  const mine = receipts.filter((r) => r.tag === `rpe-${t.id}`).sort((a, b) => a.at - b.at)[0];
  if (mine) {
    const late = mine.at - t.due;
    return late <= ON_TIME_MS ? { k: 'on-time', at: mine.at } : { k: 'late', at: mine.at, min: Math.max(2, Math.round(late / 60_000)) };
  }
  if (now < t.due + 3 * 60_000) return { k: 'waiting' };
  return { k: 'missing', sent: sent ? (sent.find((s) => s.event === t.id) ?? null) : undefined };
}
