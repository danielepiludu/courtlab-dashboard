/**
 * Report del carico per un periodo (funzioni pure): sedute, RPE, indicatori del foglio sRPE
 * e, quando ci sono, minuti e INT delle partite monitorate con la schermata live.
 */
import { acwrZone, athleteSeries, athleteWeeks, entryTL, strainChange, teamSeries, teamWeeks, type AthleteDay, type TeamDay, type WeekLoad } from '@/engine/load';
import { weekEnd } from './weeksText';
import { toLoadEntries } from '@/db/rpeRepo';
import { compareSurname, tlMinutes, type Game, type GameReport, type Player, type RpeEntry, type Team, type TrainingSession } from '@/db/types';
import { summarize, type PlayerSummary } from '@/features/report/reportModel';

export interface MatchLoad {
  date: string;
  opponent: string;
  /** minuti giocati (ms) */
  playedMs: number;
  /** carico della partita 0–100 (null se non entrato o non calcolabile) */
  load: number | null;
  /** INT medio in campo 0–1 */
  intOnCourt: number | null;
  intPeak: number;
}

/** Riga partita di un atleta dal riepilogo del resoconto. */
export const matchLoadOf = (g: Pick<Game, 'date' | 'opponent'>, p: PlayerSummary): MatchLoad => ({
  date: g.date,
  opponent: g.opponent,
  playedMs: p.playedMs,
  load: p.playedMs > 0 && Number.isFinite(p.load) ? p.load : null,
  intOnCourt: Number.isFinite(p.intOnCourt) ? p.intOnCourt : null,
  intPeak: p.intPeak,
});

/** Settimana del report con lo strain rispetto alle 4 settimane precedenti (calcolato su tutto lo storico). */
export type ReportWeek = WeekLoad & { change: number | null };

/** Settimane con almeno una seduta che toccano il periodo; "oggi" = ultimo giorno del periodo. */
function weeksInRange(all: WeekLoad[], from: string, to: string): ReportWeek[] {
  return all.map((w, i) => ({ ...w, change: strainChange(all, i) })).filter((w) => w.sessions > 0 && w.week <= to && weekEnd(w.week) >= from);
}

export interface AthleteLoad {
  player: Player;
  /** sedute del periodo con un RPE */
  answered: number;
  /** sedute del periodo senza risposta */
  missing: number;
  rpeAvg: number | null;
  tlTotal: number;
  /** TL medio per seduta con risposta */
  tlAvg: number | null;
  /** ultimo giorno del periodo (indicatori del foglio) */
  last: AthleteDay | null;
  /** giorni del periodo con Work Load sopra 1,3 / sotto 0,8 */
  daysHigh: number;
  daysLow: number;
  /** serie giorno per giorno limitata al periodo (calcolata su tutto lo storico) */
  series: AthleteDay[];
  /** seduta per seduta nel periodo */
  rows: { date: string; type: TrainingSession['type']; rpe: number | null; minutes: number; tl: number | null }[];
  matches: MatchLoad[];
  playedMs: number;
  /** carico medio per partita giocata (0–100) */
  loadAvg: number | null;
  intPeak: number | null;
  /** settimane del periodo: monotonia e strain */
  weeks: ReportWeek[];
}

export interface LoadReport {
  team: Pick<Team, 'name' | 'season' | 'primary' | 'secondary' | 'logo'>;
  from: string;
  to: string;
  windowDays: number;
  includeMatches: boolean;
  sessions: TrainingSession[];
  matchSessions: number;
  teamDays: (TeamDay & { type: TrainingSession['type'] | 'misto' })[];
  rpeAvg: number | null;
  tlAvg: number | null;
  /** risposte / (sedute × atleti) */
  responseRate: number | null;
  zones: { high: number; ok: number; low: number };
  athletes: AthleteLoad[];
  /** partite monitorate (schermata live) nel periodo */
  liveGames: number;
  /** settimane della squadra nel periodo: monotonia e strain */
  weeks: ReportWeek[];
}

export interface LoadReportInput {
  team: LoadReport['team'];
  players: Player[];
  sessions: TrainingSession[];
  entries: RpeEntry[];
  games?: Game[];
  reports?: GameReport[];
  from: string;
  to: string;
  windowDays: number;
  /** false = solo allenamenti (le sedute di tipo Partita restano fuori dal calcolo) */
  includeMatches?: boolean;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const inRange = (d: string, from: string, to: string) => d >= from && d <= to;

export function buildLoadReport(i: LoadReportInput): LoadReport {
  const players = [...i.players].sort(compareSurname);
  const includeMatches = i.includeMatches ?? true;
  const all = [...i.sessions].filter((s) => includeMatches || s.type !== 'partita').sort((a, b) => a.date.localeCompare(b.date));
  const sessions = all.filter((s) => inRange(s.date, i.from, i.to));
  const sessionIds = new Set(sessions.map((s) => s.id));
  const load = toLoadEntries(all, i.entries, players);

  // partite monitorate nel periodo
  const gameById = new Map((i.games ?? []).map((g) => [g.id, g]));
  const liveReports = (i.reports ?? [])
    .map((r) => ({ r, g: gameById.get(r.gameId) }))
    .filter((x): x is { r: GameReport; g: Game } => !!x.g && inRange(x.g.date, i.from, i.to))
    .sort((a, b) => a.g.date.localeCompare(b.g.date));
  const summaries = liveReports.map(({ r, g }) => ({ g, s: summarize(r) }));

  const typeByDate = new Map<string, TrainingSession['type'] | 'misto'>();
  for (const s of sessions) typeByDate.set(s.date, typeByDate.has(s.date) && typeByDate.get(s.date) !== s.type ? 'misto' : s.type);

  const athletes: AthleteLoad[] = players.map((p) => {
    const mine = i.entries.filter((e) => e.playerId === p.id && sessionIds.has(e.sessionId) && e.rpe != null);
    const tls = mine.map((e) => {
      const s = sessions.find((x) => x.id === e.sessionId);
      return entryTL({ rpe: e.rpe, minutes: s ? tlMinutes(s, e) : null }) ?? 0;
    });
    const series = athleteSeries(load, p.id!, i.windowDays).filter((d) => inRange(d.date, i.from, i.to));
    const matches: MatchLoad[] = summaries.flatMap(({ g, s }) => {
      const ps = s.players.find((x) => x.id === p.id);
      return ps ? [matchLoadOf(g, ps)] : [];
    });
    const loads = matches.map((m) => m.load).filter((v): v is number => v != null);
    return {
      player: p,
      answered: mine.length,
      missing: sessions.length - mine.length,
      rpeAvg: mean(mine.map((e) => e.rpe as number)),
      tlTotal: tls.reduce((a, b) => a + b, 0),
      tlAvg: mean(tls),
      last: series[series.length - 1] ?? null,
      daysHigh: series.filter((d) => d.tl != null && acwrZone(d.acwr) === 'high').length,
      daysLow: series.filter((d) => d.tl != null && acwrZone(d.acwr) === 'low').length,
      series,
      rows: sessions.map((s) => {
        const e = i.entries.find((x) => x.sessionId === s.id && x.playerId === p.id);
        const minutes = tlMinutes(s, e);
        return { date: s.date, type: s.type, rpe: e?.rpe ?? null, minutes, tl: entryTL({ rpe: e?.rpe ?? null, minutes }) };
      }),
      matches,
      playedMs: matches.reduce((a, m) => a + m.playedMs, 0),
      loadAvg: mean(loads),
      intPeak: matches.length ? Math.max(...matches.map((m) => m.intPeak)) : null,
      weeks: weeksInRange(athleteWeeks(load, p.id!, i.to), i.from, i.to),
    };
  });

  const zones = { high: 0, ok: 0, low: 0 };
  for (const a of athletes) {
    const z = a.answered ? acwrZone(a.last?.acwr ?? null) : null;
    if (z) zones[z]++;
  }
  const answeredAll = athletes.reduce((n, a) => n + a.answered, 0);
  const allRpe = i.entries.filter((e) => sessionIds.has(e.sessionId) && e.rpe != null && players.some((p) => p.id === e.playerId));
  const teamDays = teamSeries(load, i.windowDays)
    .filter((d) => inRange(d.date, i.from, i.to) && d.count > 0)
    .map((d) => ({ ...d, type: typeByDate.get(d.date) ?? 'basket' }));

  return {
    team: i.team,
    from: i.from,
    to: i.to,
    windowDays: i.windowDays,
    includeMatches,
    sessions,
    matchSessions: sessions.filter((s) => s.type === 'partita').length,
    teamDays,
    rpeAvg: mean(allRpe.map((e) => e.rpe as number)),
    tlAvg: mean(teamDays.flatMap((d) => (d.avg != null ? [d.avg] : []))),
    responseRate: sessions.length && players.length ? answeredAll / (sessions.length * players.length) : null,
    zones,
    athletes,
    liveGames: liveReports.length,
    weeks: weeksInRange(teamWeeks(load, i.to), i.from, i.to),
  };
}

/** Periodi predefiniti per il report. */
export function presetRange(kind: 'week' | 'month' | 'season', today: string, firstDate?: string): { from: string; to: string } {
  const d = new Date(`${today}T12:00:00Z`);
  const back = (days: number) => new Date(d.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  if (kind === 'week') return { from: back(6), to: today };
  if (kind === 'month') return { from: back(27), to: today };
  return { from: firstDate && firstDate < today ? firstDate : back(27), to: today };
}
