import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, buildGrid, overlaps, parseCell, planWeek, weekKey, type PdfExtract, type PdfText } from './parse';
import { eventsToIcs, icsPartEvents } from './scheduleRepo';
import type { ScheduleEvent } from '@/db/types';

// Orario di fantasia con la stessa impaginazione della griglia della società (A4 orizzontale, coordinate PDF)
const DAYS = ['Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato', 'Domenica'];
const COL = (k: number) => 230 + k * 76;
const t = (str: string, cx: number, y: number): PdfText => ({ str, x: cx - str.length * 2, y, w: str.length * 4, h: 8 });
function extract(rows: { label: string; cells: string[][] }[], dates = ['30/11', '01/12', '02/12', '03/12', '04/12', '05/12', '06/12']): PdfExtract {
  const items: PdfText[] = [];
  DAYS.forEach((d, k) => items.push(t(d, COL(k), 532)));
  dates.forEach((d, k) => items.push(t(d, COL(k), 512)));
  const hLines = [540, 527, 502];
  let top = 502;
  for (const r of rows) {
    const lines = Math.max(1, ...r.cells.map((c) => c.length));
    const h = lines * 9.5 + 10;
    const mid = top - h / 2;
    items.push(t(r.label, 150, mid - 4));
    r.cells.forEach((cell, k) => cell.forEach((line, i) => items.push(t(line, COL(k), mid - 4 + ((cell.length - 1) / 2 - i) * 9.5))));
    top -= h;
    hLines.push(top);
  }
  return { items, hLines };
}
const E: string[] = [];
const fixture = extract([
  { label: 'SERIE C U19ECC', cells: [['PF 19.15/20.15', 'BK 20.15/21.45', 'Palestra A'], E, E, E, E, ['Alfa - DB', '18.45'], E] },
  {
    label: 'U17 ECC',
    cells: [
      ['GR1 15.30/16.15', 'GR2 16.15/17.00', 'BK 16.45/18.00', 'Palestra A'],
      ['18.15/20.00', 'Campo1'],
      ['GR1 19.15/20.15', 'BK 20.30/22.00', 'Palestra A'],
      ['rosso 20.00/21.15', 'Blu 21.15/22.30', 'Palestra A'],
      ['GR2 18.00/19.00', 'BK 19.00/20.30', 'Palestra A'],
      ['DB - Beta', '16.15'],
      E,
    ],
  },
  { label: 'U17 GOLD', cells: [['18.00/19.30', 'Campo 1'], E, ['GR1 17.30/18.15', 'GR2 18.15/19.00'], ['17.00/18.30', 'Campo 2'], E, E, ['DB - Gamma', '12.00']] },
  { label: 'U14', cells: [['16.30/18.00', 'Campo 3'], ['14.45/16.00', 'Campo 1'], E, ['15.00/17.00', 'Palestra A'], E, ['U15S', 'Delta - DB', '17.30'], E] },
  { label: 'AQ BIG', cells: [['19:00-20:15'], E, E, ['19:00-20:00'], E, E, E] },
]);

describe('orario settimanale: griglia', () => {
  const g = buildGrid(fixture, '2026-11-29')!;
  it('date dei giorni (anno più vicino a oggi, anche a cavallo di mese)', () => {
    expect(g.dates).toEqual(['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
    expect(weekKey(g)).toBe('2026-11-30');
    expect(buildGrid(extract([{ label: 'U14', cells: [['15.00/17.00'], E, E, E, E, E, E] }], ['29/12', '30/12', '31/12', '01/01', '02/01', '03/01', '04/01']), '2026-12-27')!.dates[3]).toBe('2027-01-01');
  });
  it('righe e celle', () => {
    expect(g.rows.map((r) => r.label)).toEqual(['SERIE C U19ECC', 'U17 ECC', 'U17 GOLD', 'U14', 'AQ BIG']);
    expect(g.rows[1].cells[0]).toEqual(['GR1 15.30/16.15', 'GR2 16.15/17.00', 'BK 16.45/18.00', 'Palestra A']);
  });
  it('senza griglia riconoscibile', () => {
    expect(buildGrid({ items: [t('Ciao', 100, 100)], hLines: [] }, '2026-11-29')).toBeNull();
  });
});

describe('orario settimanale: celle', () => {
  it('tipi, orari e impianto', () => {
    expect(parseCell(['GR 1 15.30/16.30', 'Rosso 19.00/20.30', 'Blu 20.30/22.00', 'Palestra A'])).toEqual([
      { start: '15:30', end: '16:30', prefix: 'GR 1', kind: 'gr', venue: 'Palestra A' },
      { start: '19:00', end: '20:30', prefix: 'Rosso', kind: 'tech', venue: 'Palestra A' },
      { start: '20:30', end: '22:00', prefix: 'Blu', kind: 'tech', venue: 'Palestra A' },
    ]);
    expect(parseCell(['18.15/20.00', 'Campo1'])[0].venue).toBe('Campo 1');
    expect(parseCell(['19:00-20:15'])[0]).toMatchObject({ start: '19:00', end: '20:15', kind: 'tech', venue: '' });
    expect(parseCell(['IND 14.30/15.30', 'Palestra A'])[0].kind).toBe('ind');
  });
  it('le partite non sono allenamenti', () => {
    expect(parseCell(['Alfa - DB', '18.45'])).toEqual([]);
    expect(parseCell(['U15S', 'Delta - DB', '17.30'])).toEqual([]);
  });
});

describe('orario settimanale: impegni con le mie regole', () => {
  const plan = planWeek(buildGrid(fixture, '2026-11-29')!, DEFAULT_RULES);
  const sel = plan.filter((e) => e.selected).map((e) => `${e.date} ${e.start}-${e.end} ${e.group} ${e.kind}${e.rpe ? ` RPE${e.minutes}` : ''}`);
  it('U17 ECC: palestra unita (GR1+GR2), tecnici con RPE; U17 GOLD solo palestra; U14 la seduta di 2 ore', () => {
    expect(sel).toEqual([
      '2026-11-30 15:30-17:00 U17 ECC palestra',
      '2026-11-30 16:45-18:00 U17 ECC tecnico RPE75',
      '2026-12-01 18:15-20:00 U17 ECC tecnico RPE105',
      '2026-12-02 17:30-19:00 U17 GOLD palestra',
      '2026-12-02 19:15-20:15 U17 ECC palestra',
      '2026-12-02 20:30-22:00 U17 ECC tecnico RPE90',
      '2026-12-03 15:00-17:00 U14 tecnico',
      '2026-12-03 20:00-22:30 U17 ECC tecnico RPE75', // Rosso/Blu: un impegno, 75′ a gruppo
      '2026-12-04 18:00-19:00 U17 ECC palestra',
      '2026-12-04 19:00-20:30 U17 ECC tecnico RPE90',
    ]);
  });
  it('le altre sedute della U14 sono proposte ma non selezionate; altre squadre e partite escluse', () => {
    expect(plan.filter((e) => e.group === 'U14' && !e.selected)).toHaveLength(2);
    expect(plan.some((e) => e.group === 'SERIE C U19ECC' || e.group === 'AQ BIG')).toBe(false);
    expect(plan.some((e) => e.date === '2026-12-05')).toBe(false);
  });
  it('sovrapposizioni tra squadre diverse', () => {
    expect(overlaps(plan)).toHaveLength(0);
    const clash = plan.map((e) => (e.group === 'U14' && e.date === '2026-11-30' ? { ...e, selected: true } : e));
    expect(overlaps(clash).map(([a, b]) => `${a.group}/${b.group}`)).toEqual(['U17 ECC/U14', 'U14/U17 ECC']);
  });
});

describe('calendario del telefono (.ics)', () => {
  const ev = (p: Partial<ScheduleEvent>): ScheduleEvent => ({ teamId: 1, week: '2026-11-30', date: '2026-12-01', start: '18:15', end: '20:00', group: 'U17 ECC', kind: 'tecnico', venue: 'Campo 1', detail: '18.15/20.00', minutes: 105, rpe: true, createdAt: 0, updatedAt: 0, ...p });
  const both = [ev({}), ev({ kind: 'palestra', rpe: false, start: '15:30', end: '17:00', detail: 'GR1, GR2' })];
  const ics = eventsToIcs(both);
  const events = (s: string) => s.split('BEGIN:VEVENT').slice(1);
  it('tutto insieme: sedute, tecnici e "Manda RPE" a fine allenamento', () => {
    expect(events(ics)).toHaveLength(3);
    expect(ics).toContain('DTSTART:20261201T181500');
    expect(ics).toContain('SUMMARY:U17 ECC · Allenamento');
    expect(ics).toContain('LOCATION:Campo 1');
    expect(ics).toContain('DESCRIPTION:GR1\\, GR2');
    const rpe = events(ics).find((e) => e.includes('SUMMARY:Manda RPE · U17 ECC'))!;
    expect(rpe).toContain('DTSTART:20261201T200000');
    expect(rpe).toContain('DTEND:20261201T201000');
    expect(rpe).toContain('TRIGGER:PT0M');
    expect(ics).not.toContain('RELATED=END');
  });
  it('le mie sedute: avviso 30 minuti prima', () => {
    const mine = eventsToIcs(icsPartEvents(both, 'mine'), ['mine']);
    expect(events(mine)).toHaveLength(1);
    expect(mine).toContain('SUMMARY:U17 ECC · Palestra');
    expect(mine).toContain('TRIGGER:-PT30M');
    expect(mine.match(/BEGIN:VALARM/g)).toHaveLength(1);
  });
  it('tecnici: in agenda senza avviso', () => {
    const tech = eventsToIcs(icsPartEvents(both, 'tech'), ['tech']);
    expect(events(tech)).toHaveLength(1);
    expect(tech).toContain('SUMMARY:U17 ECC · Allenamento');
    expect(tech).not.toContain('VALARM');
    expect(tech).not.toContain('Manda RPE');
  });
  it('solo "Manda RPE": niente allenamenti', () => {
    const only = eventsToIcs(icsPartEvents(both, 'rpe'), ['rpe']);
    expect(events(only)).toHaveLength(1);
    expect(only).toContain('SUMMARY:Manda RPE · U17 ECC');
    expect(only).toContain('TRIGGER:PT0M');
    expect(only).not.toContain('U17 ECC · Allenamento');
    expect(only).not.toContain('Palestra');
  });
  it('allenamento che finisce a mezzanotte: il promemoria non passa al giorno dopo', () => {
    const late = eventsToIcs([ev({ start: '22:30', end: '23:55' })], ['rpe']);
    expect(late).toContain('DTSTART:20261201T235500');
    expect(late).toContain('DTEND:20261201T235500');
  });
});
