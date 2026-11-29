import { db } from '@/db/db';
import { newSession, saveSession } from '@/db/rpeRepo';
import type { ScheduleEvent } from '@/db/types';
import { DEFAULT_RULES, type PlannedEvent, type ScheduleRules } from './parse';


const RULES_KEY = 'schedule:rules';
const now = () => Date.now();

export async function loadRules(): Promise<ScheduleRules> {
  const v = (await db.kv.get(RULES_KEY))?.value as ScheduleRules | undefined;
  return v && Object.keys(v).length ? v : DEFAULT_RULES;
}
export async function saveRules(rules: ScheduleRules) {
  await db.kv.put({ key: RULES_KEY, value: rules, updatedAt: now() });
}

const keyOf = (e: Pick<ScheduleEvent, 'group' | 'date' | 'start' | 'kind'>) => `${e.group.toUpperCase()}|${e.date}|${e.start}|${e.kind}`;

/**
 * Salva gli impegni della settimana: un orario ricaricato sostituisce quello della stessa settimana.
 * Gli impegni già gestiti (RPE mandato) conservano il loro stato.
 */
export async function saveWeek(teamId: number, week: string, planned: PlannedEvent[]): Promise<number> {
  const chosen = planned.filter((p) => p.selected);
  await db.transaction('rw', db.events, async () => {
    const old = await db.events.where('week').equals(week).filter((e) => e.teamId === teamId).toArray();
    const prev = new Map(old.map((e) => [keyOf(e), e]));
    await db.events.bulkDelete(old.map((e) => e.id!));
    const t = now();
    await db.events.bulkAdd(
      chosen.map((p) => {
        const was = prev.get(keyOf(p));
        return {
          teamId,
          week,
          date: p.date,
          start: p.start,
          end: p.end,
          group: p.group,
          kind: p.kind,
          venue: p.venue,
          detail: p.detail,
          minutes: p.minutes,
          rpe: p.rpe,
          ...(was?.sessionId != null ? { sessionId: was.sessionId } : {}),
          ...(was?.done ? { done: true } : {}),
          createdAt: was?.createdAt ?? t,
          updatedAt: t,
        };
      }),
    );
  });
  return chosen.length;
}

export async function deleteWeek(teamId: number, week: string) {
  await db.events.where('week').equals(week).filter((e) => e.teamId === teamId).delete();
}

const endTime = (e: Pick<ScheduleEvent, 'date' | 'end'>) => new Date(`${e.date}T${e.end}:00`).getTime();

/** Allenamenti tecnici finiti (negli ultimi 2 giorni) per cui l'RPE non è ancora stato mandato. */
export function dueReminders(events: ScheduleEvent[], at = now()): ScheduleEvent[] {
  return events
    .filter((e) => e.rpe && !e.done && endTime(e) <= at && at - endTime(e) < 2 * 86_400_000)
    .sort((a, b) => endTime(b) - endTime(a));
}

/** Prossimo promemoria RPE (per avvisare all'ora esatta mentre l'app è aperta). */
export function nextReminder(events: ScheduleEvent[], at = now()): ScheduleEvent | null {
  return events.filter((e) => e.rpe && !e.done && endTime(e) > at).sort((a, b) => endTime(a) - endTime(b))[0] ?? null;
}
export const reminderAt = endTime;

/**
 * "Manda RPE": crea (o riusa) la seduta RPE dell'allenamento e segna il promemoria come gestito.
 * Restituisce l'id della seduta da aprire.
 */
export async function sessionForEvent(e: ScheduleEvent): Promise<number> {
  return db.transaction('rw', db.events, db.sessions, async () => {
    let id = e.sessionId != null && (await db.sessions.get(e.sessionId)) ? e.sessionId : undefined;
    if (id == null) {
      // seduta dello stesso giorno già creata a mano e non collegata ad altri impegni
      const linked = new Set((await db.events.where('date').equals(e.date).toArray()).map((x) => x.sessionId).filter((x): x is number => x != null));
      const same = (await db.sessions.where('date').equals(e.date).toArray()).find((s) => s.teamId === e.teamId && s.type === 'basket' && s.id != null && !linked.has(s.id));
      id = same?.id ?? (await saveSession({ ...newSession(e.teamId, e.date, e.minutes), notes: `${e.group} · ${e.start}–${e.end}` }));
    }
    await db.events.update(e.id!, { sessionId: id, done: true, updatedAt: now() });
    return id;
  });
}

export async function dismissReminder(e: ScheduleEvent) {
  await db.events.update(e.id!, { done: true, updatedAt: now() });
}

/**
 * File .ics per il calendario del telefono: solo le sedute a cui partecipo (palestra, U14…),
 * con avviso 30 minuti prima. Gli allenamenti tecnici con RPE non ci vanno: a fine allenamento
 * arriva la notifica di Courtlab.
 */
export const calendarEvents = (events: ScheduleEvent[]) => events.filter((e) => !e.rpe);

export function eventsToIcs(events: ScheduleEvent[]): string {
  const dt = (date: string, hm: string) => `${date.replace(/-/g, '')}T${hm.replace(':', '')}00`;
  const esc = (s: string) => s.replace(/[\\,;]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Courtlab//Orario//IT', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const e of calendarEvents(events)) {
    const title = `${e.group} · ${e.kind === 'palestra' ? 'Palestra' : 'Allenamento'}`;
    lines.push(
      'BEGIN:VEVENT',
      `UID:courtlab-${e.group.replace(/\s+/g, '')}-${e.date}-${e.start.replace(':', '')}-${e.kind}@courtlab`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${dt(e.date, e.start)}`,
      `DTEND:${dt(e.date, e.end)}`,
      `SUMMARY:${esc(title)}`,
      ...(e.venue ? [`LOCATION:${esc(e.venue)}`] : []),
      `DESCRIPTION:${esc(e.detail)}`,
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${esc(`${title} alle ${e.start}`)}`,
      'TRIGGER:-PT30M',
      'END:VALARM',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
