import type { ScheduleEvent } from '@/db/types';

/** Versione del database delle notifiche richiesta da questa app (3 = conferma del telefono e invii ripetuti, 4 = prova a schermo spento). */
export const PUSH_DB_VERSION = 4;

const endTime = (e: Pick<ScheduleEvent, 'date' | 'end'>) => new Date(`${e.date}T${e.end}:00`).getTime();
const iso = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Allenamenti con RPE ancora da notificare (finiti da meno di 45 minuti o in arrivo nei prossimi 13 giorni)
 * che il server non ha: per questi la notifica non può partire.
 */
export function missingOnServer(events: ScheduleEvent[], serverIds: string[], at = Date.now()): ScheduleEvent[] {
  const have = new Set(serverIds.map(String));
  const last = iso(at + 13 * 86_400_000);
  return events
    .filter((e) => e.rpe && !e.done && e.id != null && endTime(e) > at - 45 * 60_000 && e.date <= last && !have.has(String(e.id)))
    .sort((a, b) => endTime(a) - endTime(b));
}
