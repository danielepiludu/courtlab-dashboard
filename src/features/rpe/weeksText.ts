import { monotonyZone, type MonotonyZone, type WeekLoad } from '@/engine/load';

/** Testi della monotonia, condivisi da schermata, PDF ed Excel. */
export const MONOTONY_LABEL: Record<MonotonyZone, string> = { ok: 'Varia bene', watch: 'Attenzione', high: 'Troppo uguale' };

/** Stato della monotonia di una settimana (anche con i giorni tutti uguali). */
export const weekZone = (w: Pick<WeekLoad, 'monotony' | 'flat'>): MonotonyZone | null => (w.flat ? 'high' : monotonyZone(w.monotony));

const MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
/** Domenica della settimana (YYYY-MM-DD) */
export const weekEnd = (monday: string) => new Date(Date.parse(`${monday}T12:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);

/** "7–13 dic", "30 nov – 6 dic" */
export function weekLabel(monday: string) {
  const end = weekEnd(monday);
  const [ma, da] = [+monday.slice(5, 7) - 1, +monday.slice(8, 10)];
  const [mb, db] = [+end.slice(5, 7) - 1, +end.slice(8, 10)];
  return ma === mb ? `${da}–${db} ${MONTHS[mb]}` : `${da} ${MONTHS[ma]} – ${db} ${MONTHS[mb]}`;
}

/** Nota sotto la settimana: perché manca la monotonia, o lo strain rispetto alle settimane precedenti. */
export function weekNote(w: WeekLoad, change: number | null): string {
  if (w.missing > 0) return `${w.missing} ${w.missing === 1 ? 'giorno' : 'giorni'} senza RPE: monotonia non calcolabile`;
  if (w.flat) return 'Giorni tutti uguali, senza riposo: monotonia al massimo';
  if (w.monotony == null) return w.complete ? '' : 'Pochi giorni per calcolare la monotonia';
  if (change == null) return '';
  const pct = Math.round(change * 100);
  return pct === 0 ? 'Strain uguale alle 4 settimane prima' : `Strain ${pct > 0 ? '+' : '-'}${Math.abs(pct)}% rispetto alle 4 settimane prima`;
}
