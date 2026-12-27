/**
 * Carico interno da sRPE (session-RPE, Foster): funzioni PURE che replicano il foglio "sRPE 2026/27".
 *
 *  TL (per inserimento)   = RPE × minuti
 *  TL giornaliero atleta  = somma dei TL dell'atleta in quel giorno
 *  Media Personale        = media dei TL giornalieri > 0 dell'atleta negli ultimi N giorni di calendario (oggi incluso)
 *  Media Squadra          = media di tutti i TL (singoli inserimenti) della squadra negli stessi N giorni
 *  Work Load (A:C)        = TL del giorno ÷ Media Personale; senza TL quel giorno ripete il valore precedente
 *  Limiti                 = 1,3 (superiore) e 0,8 (inferiore)
 */

export const LOAD_CONFIG = {
  /** finestra della media mobile in giorni di calendario (cella J2 del foglio) */
  windowDays: 7,
  upperLimit: 1.3,
  lowerLimit: 0.8,
};

export interface LoadEntry<A = string | number> {
  athlete: A;
  /** YYYY-MM-DD */
  date: string;
  rpe: number | null;
  minutes: number | null;
}

export interface AthleteDay {
  date: string;
  /** TL del giorno (null se nessun RPE) */
  tl: number | null;
  rolAvg: number | null;
  teamRol: number | null;
  acwr: number | null;
}

export const entryTL = (e: Pick<LoadEntry, 'rpe' | 'minutes'>): number | null => (e.rpe == null || e.minutes == null ? null : e.rpe * e.minutes);

const DAY = 86_400_000;
const toDay = (iso: string) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Serie giornaliera di un atleta: le date sono quelle in cui l'atleta compare (anche senza RPE). */
export function athleteSeries<A>(entries: LoadEntry<A>[], athlete: A, windowDays = LOAD_CONFIG.windowDays): AthleteDay[] {
  const byDate = new Map<string, number | null>();
  for (const e of entries) {
    if (e.athlete !== athlete) continue;
    const t = entryTL(e);
    const prev = byDate.get(e.date) ?? null;
    byDate.set(e.date, t == null ? prev : (prev ?? 0) + t);
  }
  const days = [...byDate.entries()].map(([date, tl]) => ({ date, day: toDay(date), tl })).sort((a, b) => a.day - b.day);
  const team = entries.map((e) => ({ day: toDay(e.date), tl: entryTL(e) })).filter((x): x is { day: number; tl: number } => x.tl != null);

  let prevAcwr: number | null = null;
  return days.map(({ date, day, tl }) => {
    const from = day - windowDays + 1;
    const rolAvg = mean(days.filter((x) => x.day >= from && x.day <= day && (x.tl ?? 0) > 0).map((x) => x.tl as number));
    const teamRol = mean(team.filter((x) => x.day >= from && x.day <= day).map((x) => x.tl));
    const cur = tl != null && tl > 0 && rolAvg ? tl / rolAvg : null;
    const acwr = cur ?? prevAcwr;
    prevAcwr = acwr;
    return { date, tl, rolAvg, teamRol, acwr };
  });
}

/** Team TL di ogni giorno: totale e media per atleta che ha risposto. */
export function teamDaily<A>(entries: LoadEntry<A>[]): { date: string; total: number; avg: number; count: number }[] {
  const m = new Map<string, number[]>();
  for (const e of entries) {
    const t = entryTL(e);
    if (t == null) continue;
    m.set(e.date, [...(m.get(e.date) ?? []), t]);
  }
  return [...m.entries()]
    .map(([date, xs]) => ({ date, total: xs.reduce((a, b) => a + b, 0), avg: xs.reduce((a, b) => a + b, 0) / xs.length, count: xs.length }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export interface TeamDay {
  date: string;
  /** TL medio degli atleti che hanno risposto */
  avg: number | null;
  total: number;
  count: number;
  /** media mobile della squadra (stessa definizione di "Media squadra") */
  teamRol: number | null;
}

/** Serie della squadra: per ogni data con almeno un inserimento, TL medio e media mobile di squadra. */
export function teamSeries<A>(entries: LoadEntry<A>[], windowDays = LOAD_CONFIG.windowDays): TeamDay[] {
  const dates = [...new Set(entries.map((e) => e.date))].sort();
  const team = entries.map((e) => ({ day: toDay(e.date), date: e.date, tl: entryTL(e) })).filter((x): x is { day: number; date: string; tl: number } => x.tl != null);
  return dates.map((date) => {
    const day = toDay(date);
    const today = team.filter((x) => x.date === date).map((x) => x.tl);
    const total = today.reduce((a, b) => a + b, 0);
    return { date, avg: mean(today), total, count: today.length, teamRol: mean(team.filter((x) => x.day >= day - windowDays + 1 && x.day <= day).map((x) => x.tl)) };
  });
}

/** Zona del Work Load rispetto ai limiti. */
export function acwrZone(v: number | null): 'low' | 'ok' | 'high' | null {
  if (v == null) return null;
  return v > LOAD_CONFIG.upperLimit ? 'high' : v < LOAD_CONFIG.lowerLimit ? 'low' : 'ok';
}

/** Scala RPE CR-10 (Borg/Foster) con le descrizioni del foglio. */
export const RPE_SCALE: { value: number; label: string; note?: string }[] = [
  { value: 0, label: 'Nessuna sensazione' },
  { value: 0.5, label: 'Molto, molto debole', note: 'appena percettibile' },
  { value: 1, label: 'Molto debole' },
  { value: 2, label: 'Debole', note: 'leggero' },
  { value: 3, label: 'Moderato' },
  { value: 4, label: "Un po' forte" },
  { value: 5, label: 'Forte', note: 'pesante' },
  { value: 6, label: 'Discretamente pesante' },
  { value: 7, label: 'Molto forte' },
  { value: 8, label: 'Pesante' },
  { value: 9, label: 'Molto, molto forte' },
  { value: 10, label: 'Massimale', note: 'sforzo quasi massimale' },
];

// ── settimane: monotonia e strain (Foster) ──────────────────────────────────

/** Soglie della monotonia (Foster): sopra 2 la settimana è troppo uguale. */
export const MONOTONY_LIMITS = { watch: 1.5, high: 2 };
export type MonotonyZone = 'ok' | 'watch' | 'high';
export const monotonyZone = (v: number | null): MonotonyZone | null => (v == null ? null : v > MONOTONY_LIMITS.high ? 'high' : v >= MONOTONY_LIMITS.watch ? 'watch' : 'ok');

export interface WeekLoad {
  /** lunedì della settimana (YYYY-MM-DD) */
  week: string;
  /** TL di ogni giorno da lunedì a domenica: 0 = nessuna seduta (riposo), null = RPE mancante o giorno non ancora arrivato */
  days: (number | null)[];
  /** giorni considerati (la settimana in corso arriva fino a oggi) */
  counted: number;
  /** giorni con almeno una seduta */
  sessions: number;
  /** giorni con seduta ma senza RPE */
  missing: number;
  /** TL della settimana (somma dei giorni) */
  total: number;
  /** media del TL giornaliero */
  mean: number | null;
  /** deviazione standard del TL giornaliero (campionaria, come DEV.ST di Excel) */
  sd: number | null;
  /** media ÷ deviazione standard; null se non calcolabile (RPE mancanti, meno di 2 giorni, giorni tutti uguali) */
  monotony: number | null;
  /** TL della settimana × monotonia */
  strain: number | null;
  /** settimana finita (fino a domenica) */
  complete: boolean;
  /** tutti i giorni con lo stesso TL (deviazione standard 0): monotonia al massimo, non esprimibile come numero */
  flat: boolean;
}

const isoOf = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
/** lunedì della settimana di un giorno (numero di giorni dal 1970) */
const mondayOf = (day: number) => day - ((new Date(day * DAY).getUTCDay() + 6) % 7);

/** Settimana (lun–dom) da TL giornalieri: i giorni senza seduta valgono 0. */
export function weekFromDays(week: string, daily: Map<number, number | null>, today: string): WeekLoad {
  const start = toDay(week);
  const last = Math.min(start + 6, toDay(today));
  const days: (number | null)[] = [];
  for (let d = start; d <= start + 6; d++) days.push(d > last ? null : daily.has(d) ? (daily.get(d) ?? null) : 0);
  const counted = Math.max(0, last - start + 1);
  const span = days.slice(0, counted);
  const missing = span.filter((x) => x == null).length;
  const known = span.filter((x): x is number => x != null);
  const total = known.reduce((a, b) => a + b, 0);
  const sessions = [...daily.keys()].filter((d) => d >= start && d <= last).length;
  let mean: number | null = null;
  let sd: number | null = null;
  let monotony: number | null = null;
  let flat = false;
  if (!missing && counted >= 2) {
    const m = total / counted;
    const s = Math.sqrt(known.reduce((a, x) => a + (x - m) ** 2, 0) / (counted - 1));
    mean = m;
    sd = s;
    monotony = s > 0 && m > 0 ? m / s : null;
    flat = s === 0 && m > 0;
  }
  return { week, days, counted, sessions, missing, total, mean, sd, monotony, strain: monotony == null ? null : total * monotony, complete: toDay(today) >= start + 6, flat };
}

/** TL giornaliero per atleta: somma delle sedute; null se in quel giorno manca un RPE. */
function dailyByAthlete<A>(entries: LoadEntry<A>[]): Map<A, Map<number, number | null>> {
  const out = new Map<A, Map<number, number | null>>();
  for (const e of entries) {
    const m = out.get(e.athlete) ?? new Map<number, number | null>();
    const day = toDay(e.date);
    const t = entryTL(e);
    const prev = m.has(day) ? m.get(day)! : 0;
    m.set(day, prev == null || t == null ? null : prev + t);
    out.set(e.athlete, m);
  }
  return out;
}

const weeksBetween = (first: number, today: string) => {
  const out: string[] = [];
  for (let w = mondayOf(first); w <= toDay(today); w += 7) out.push(isoOf(w));
  return out;
};

/** Settimane di un atleta, dalla prima con una seduta fino a quella di oggi. */
export function athleteWeeks<A>(entries: LoadEntry<A>[], athlete: A, today: string): WeekLoad[] {
  const daily = dailyByAthlete(entries.filter((e) => e.athlete === athlete)).get(athlete);
  if (!daily?.size) return [];
  return weeksBetween(Math.min(...daily.keys()), today).map((w) => weekFromDays(w, daily, today));
}

/**
 * Settimane della squadra: TL del giorno = media dei TL giornalieri degli atleti che hanno risposto
 * (null se nessuno ha risposto), così un RPE dimenticato non falsa la settimana.
 */
export function teamWeeks<A>(entries: LoadEntry<A>[], today: string): WeekLoad[] {
  const per = dailyByAthlete(entries);
  const sums = new Map<number, number[]>();
  for (const m of per.values())
    for (const [d, v] of m) {
      const xs = sums.get(d) ?? [];
      if (v != null) xs.push(v);
      sums.set(d, xs);
    }
  if (!sums.size) return [];
  const daily = new Map([...sums].map(([d, xs]) => [d, xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null] as const));
  return weeksBetween(Math.min(...daily.keys()), today).map((w) => weekFromDays(w, daily, today));
}

/** Strain rispetto alla media delle 4 settimane finite precedenti (es. 0,25 = +25%); null se non confrontabile. */
export function strainChange(weeks: WeekLoad[], index: number): number | null {
  const cur = weeks[index]?.strain;
  if (cur == null) return null;
  const prev = weeks
    .slice(0, index)
    .filter((w) => w.complete && w.strain != null)
    .slice(-4)
    .map((w) => w.strain as number);
  if (prev.length < 2) return null;
  const avg = prev.reduce((a, b) => a + b, 0) / prev.length;
  return avg > 0 ? cur / avg - 1 : null;
}
