/** Sedute di allenamento e RPE: lettura/scrittura e conversione per il motore di carico. */
import { db } from './db';
import { tlMinutes, type Player, type RpeEntry, type TrainingSession } from './types';
import type { LoadEntry } from '@/engine/load';
import { todayISO } from '@/lib/dates';
import { RPE_DEFAULTS } from '@/config';

const now = () => Date.now();

export function newSession(teamId: number, date = todayISO(), minutes: number = RPE_DEFAULTS.trainingMinutes): TrainingSession {
  return { teamId, date, type: 'basket', minutes, notes: '', createdAt: now(), updatedAt: now() };
}

export async function saveSession(s: TrainingSession): Promise<number> {
  return db.sessions.put({ ...s, updatedAt: now() });
}

/**
 * Una volta sola: le partite rimaste con la durata predefinita degli allenamenti (90′)
 * passano alla durata predefinita della partita (120′, dal riscaldamento alla fine).
 */
export async function migrateMatchDuration(): Promise<number> {
  const KEY = 'migration:matchMinutes120';
  if (await db.kv.get(KEY)) return 0;
  const old = await db.sessions.filter((s) => s.type === 'partita' && s.minutes === RPE_DEFAULTS.trainingMinutes).toArray();
  await db.transaction('rw', db.sessions, db.kv, async () => {
    for (const s of old) await db.sessions.put({ ...s, minutes: RPE_DEFAULTS.matchMinutes, updatedAt: now() });
    await db.kv.put({ key: KEY, value: true, updatedAt: now() });
  });
  return old.length;
}

export async function deleteSession(id: number) {
  await db.transaction('rw', db.sessions, db.rpe, async () => {
    await db.rpe.where('sessionId').equals(id).delete();
    await db.sessions.delete(id);
  });
}

/** Imposta (o cancella con rpe = null e minuti = null) l'RPE di un atleta in una seduta. */
export async function setRpe(session: TrainingSession, playerId: number, rpe: number | null, minutes: number | null = null, source: RpeEntry['source'] = 'staff') {
  const existing = await db.rpe.where('[sessionId+playerId]').equals([session.id!, playerId]).first();
  if (rpe == null && minutes == null) {
    // se la risposta era arrivata dal link, resta un segnaposto dello staff così la sincronizzazione non la reinserisce
    if (existing?.id && existing.source === 'atleta' && source === 'staff') await db.rpe.put({ ...existing, rpe: null, minutes: null, source: 'staff', updatedAt: now() });
    else if (existing?.id) await db.rpe.delete(existing.id);
    return;
  }
  await db.rpe.put({ ...(existing ?? {}), teamId: session.teamId, sessionId: session.id!, playerId, rpe, minutes, source, updatedAt: now() });
}

/**
 * Minuti giocati da un atleta in una seduta (es. partita), con o senza RPE.
 * L'RPE e la sua fonte restano invariati: se arriva dopo dal link, i minuti si conservano.
 * null = torna alla durata della seduta.
 */
export async function setMinutes(session: TrainingSession, playerId: number, minutes: number | null) {
  const existing = await db.rpe.where('[sessionId+playerId]').equals([session.id!, playerId]).first();
  if (!existing) {
    if (minutes == null) return;
    await db.rpe.put({ teamId: session.teamId, sessionId: session.id!, playerId, rpe: null, minutes, source: 'staff', updatedAt: now() });
    return;
  }
  if (existing.minutes === minutes) return;
  // solo minuti, senza RPE: togliendo i minuti non resta nulla
  if (minutes == null && existing.rpe == null && existing.source === 'staff' && existing.minutes != null) {
    await db.rpe.delete(existing.id!);
    return;
  }
  await db.rpe.put({ ...existing, minutes, updatedAt: now() });
}

/**
 * Converte sedute + RPE nel formato del motore di carico.
 * Come nel foglio, ogni atleta della rosa compare in ogni seduta (vuoto se non ha risposto).
 */
export function toLoadEntries(sessions: TrainingSession[], entries: RpeEntry[], players: Player[]): LoadEntry<number>[] {
  const bySession = new Map<number, Map<number, RpeEntry>>();
  for (const e of entries) {
    const m = bySession.get(e.sessionId) ?? new Map<number, RpeEntry>();
    m.set(e.playerId, e);
    bySession.set(e.sessionId, m);
  }
  const out: LoadEntry<number>[] = [];
  for (const s of sessions) {
    const m = bySession.get(s.id!) ?? new Map();
    for (const p of players) {
      const e = m.get(p.id!);
      out.push({ athlete: p.id!, date: s.date, rpe: e?.rpe ?? null, minutes: tlMinutes(s, e) });
    }
  }
  return out;
}
