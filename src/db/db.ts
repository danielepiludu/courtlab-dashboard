import Dexie, { type Table, type Transaction } from 'dexie';
import { type AthleteMeasures, type Game, type GameReport, type MeasureSession, type Player, type ReportPlayer, type RpeEntry, type ScheduleEvent, type Team, type TrainingSession } from './types';
import { DEFAULT_TEAM } from '@/config';
import { measureId, newId, notifyLocalChange, rpeId } from './ids';

/** Record generico chiave/valore (stato partita in corso, resoconti, impostazioni) */
export interface KV {
  key: string;
  value: unknown;
  updatedAt: number;
}

export function defaultTeam(): Team {
  const t = Date.now();
  return { ...DEFAULT_TEAM, archived: false, createdAt: t, updatedAt: t };
}

/** Tabelle sincronizzate tra i dispositivi (kv resta locale). */
export const SYNC_KINDS = ['teams', 'players', 'games', 'reports', 'sessions', 'rpe', 'msessions', 'measures', 'events'] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];

export class AppDB extends Dexie {
  teams!: Table<Team, number>;
  players!: Table<Player, number>;
  games!: Table<Game, number>;
  kv!: Table<KV, string>;
  reports!: Table<GameReport, number>;
  sessions!: Table<TrainingSession, number>;
  rpe!: Table<RpeEntry, number>;
  msessions!: Table<MeasureSession, number>;
  measures!: Table<AthleteMeasures, number>;
  events!: Table<ScheduleEvent, number>;

  constructor() {
    super('donbosco-basket-monitor');
    // v1: Fase 1 (squadra singola)
    this.version(1).stores({
      players: '++id, name, number, role, status',
      games: '++id, date, status',
      kv: 'key',
    });
    // v2: multi-squadra. I dati esistenti vengono assegnati alla squadra predefinita.
    this.version(2)
      .stores({
        teams: '++id, createdAt',
        players: '++id, teamId, name, number, role, status',
        games: '++id, teamId, date, status',
        kv: 'key',
      })
      .upgrade(async (tx: Transaction) => {
        const teamId = (await tx.table('teams').add(defaultTeam())) as number;
        await tx.table('players').toCollection().modify((p: Player) => void (p.teamId = teamId));
        await tx.table('games').toCollection().modify((g: Game) => void (g.teamId = teamId));
      });
    // v3: tabella dei resoconti (prima in kv come "report:<id>")
    this.version(3)
      .stores({
        teams: '++id, createdAt',
        players: '++id, teamId, name, number, role, status',
        games: '++id, teamId, date, status',
        kv: 'key',
        reports: 'gameId, teamId',
      })
      .upgrade(async (tx: Transaction) => {
        const old = (await tx.table('kv').where('key').startsWith('report:').toArray()) as KV[];
        const players = (await tx.table('players').toArray()) as Player[];
        for (const rec of old) {
          const live = rec.value as GameReport['live'] & { finishedAt?: number };
          const snap: ReportPlayer[] = live.called.map((id) => {
            const p = players.find((x) => x.id === id);
            return { id, name: p?.name ?? `Giocatore ${id}`, number: p?.number ?? '', role: p?.role ?? 'SF' };
          });
          await tx.table('reports').put({ gameId: live.gameId, teamId: live.teamId, finishedAt: live.finishedAt ?? rec.updatedAt, players: snap, live });
          await tx.table('kv').delete(rec.key);
        }
      });
    // v4: sedute di allenamento e RPE (carico interno sRPE)
    this.version(4).stores({
      teams: '++id, createdAt',
      players: '++id, teamId, name, number, role, status',
      games: '++id, teamId, date, status',
      kv: 'key',
      reports: 'gameId, teamId',
      sessions: '++id, teamId, date',
      rpe: '++id, teamId, sessionId, playerId, &[sessionId+playerId]',
    });
    // v5: id validi su più dispositivi; gli RPE prendono l'id derivato da seduta + atleta
    this.version(5)
      .stores({
        teams: '++id, createdAt',
        players: '++id, teamId, name, number, role, status',
        games: '++id, teamId, date, status',
        kv: 'key',
        reports: 'gameId, teamId',
        sessions: '++id, teamId, date',
        rpe: '++id, teamId, sessionId, playerId, &[sessionId+playerId]',
      })
      .upgrade(async (tx: Transaction) => {
        const t = tx.table('rpe');
        const all = (await t.toArray()) as RpeEntry[];
        await t.clear();
        await t.bulkAdd(all.map((r) => ({ ...r, id: rpeId(r.sessionId, r.playerId) })));
      });

    // v6: antropometria (rilevazioni e misure per atleta)
    this.version(6).stores({
      teams: '++id, createdAt',
      players: '++id, teamId, name, number, role, status',
      games: '++id, teamId, date, status',
      kv: 'key',
      reports: 'gameId, teamId',
      sessions: '++id, teamId, date',
      rpe: '++id, teamId, sessionId, playerId, &[sessionId+playerId]',
      msessions: '++id, teamId, date',
      measures: '++id, teamId, sessionId, playerId, &[sessionId+playerId]',
    });

    // v7: impegni dall'orario settimanale della società
    this.version(7).stores({
      teams: '++id, createdAt',
      players: '++id, teamId, name, number, role, status',
      games: '++id, teamId, date, status',
      kv: 'key',
      reports: 'gameId, teamId',
      sessions: '++id, teamId, date',
      rpe: '++id, teamId, sessionId, playerId, &[sessionId+playerId]',
      msessions: '++id, teamId, date',
      measures: '++id, teamId, sessionId, playerId, &[sessionId+playerId]',
      events: '++id, teamId, date, week',
    });

    // Id per i nuovi elementi e segnalazione delle modifiche (per la sincronizzazione)
    for (const kind of SYNC_KINDS) {
      const table = this.table(kind);
      const keyOf = (pk: unknown, obj?: Record<string, unknown>) => Number(pk ?? (kind === 'reports' ? obj?.gameId : obj?.id));
      table.hook('creating', function (pk, obj: Record<string, unknown>) {
        let key = pk;
        if (pk == null && kind !== 'reports') {
          key =
            kind === 'rpe'
              ? rpeId(obj.sessionId as number, obj.playerId as number)
              : kind === 'measures'
                ? measureId(obj.sessionId as number, obj.playerId as number)
                : newId();
        }
        notifyLocalChange(kind, keyOf(key, obj), false);
        return pk == null && kind !== 'reports' ? key : undefined;
      });
      table.hook('updating', function (_mods, pk) {
        notifyLocalChange(kind, keyOf(pk), false);
      });
      table.hook('deleting', function (pk) {
        notifyLocalChange(kind, keyOf(pk), true);
      });
    }

    // Primo avvio: crea la squadra predefinita
    this.on('populate', (tx) => {
      void tx.table('teams').add(defaultTeam());
    });
  }
}

export const db = new AppDB();

/** Chiede al browser di non cancellare i dati in caso di poco spazio. */
export async function requestPersistentStorage() {
  try {
    if (navigator.storage?.persisted && !(await navigator.storage.persisted())) {
      await navigator.storage.persist?.();
    }
  } catch {
    /* ignora */
  }
}
