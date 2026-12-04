import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, buildGrid, kindOf, labelKey, overlaps, parseCell, planWeek, ruleFor, weekKey, type PdfExtract, type PdfText } from './parse';
import { calendarEvents, eventsToIcs } from './scheduleRepo';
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

describe('orario settimanale: formato con gruppi a lettere (GR F, GR L, Gr Rosso)', () => {
  const nuovo = extract(
    [
      {
        label: 'U17 ECC',
        cells: [
          ['GR F 15.45/16.45', 'BK 16.45/18.15', 'Palestra A'],
          ['GR L 15.30/16.30', 'BK 16.30/17.00', 'Palestra A'],
          ['PF GR L 17.30/18.30', 'Gr Rosso 19.30/21.00', 'Gr Blu 19.30/21.00', 'Campo'],
          ['15.00/17.00', 'Campo 1'],
          ['GR F 18.00/19.00', 'BK 19.00/20.30', 'Palestra A'],
          ['Zeta - DB', '18.30'],
          E,
        ],
      },
      { label: 'U17 GOLD', cells: [['12.00/13.00 tiro', 'Palestra A', 'BK 19.30/21.00', 'Campo 2'], E, ['GR1 15.45/16.30', 'GR2 16.30/17.15', 'Palestra A'], E, E, E, E] },
      { label: 'U14', cells: [['16.30/18.00', 'Campo 3'], E, E, ['BK + PF 15.00/17.00', 'Campo 2'], E, E, ['U14G', 'Eta - DB', '11.30']] },
    ],
    ['07/12', '08/12', '09/12', '10/12', '11/12', '12/12', '13/12'],
  );
  it('tipi dei blocchi', () => {
    const k = (line: string) => parseCell([line])[0].kind;
    expect(['GR F 15.45/16.45', 'GR L 15.30/16.30', 'GRF 15.30/16.30', 'GR1 15.30/16.15', 'GR 1 15.30/16.30'].map(k)).toEqual(['gr', 'gr', 'gr', 'gr', 'gr']);
    expect(['PF 19.15/20.15', 'PF GR L 17.30/18.30'].map(k)).toEqual(['pf', 'pf']);
    expect(['BK 16.45/18.15', 'Gr Rosso 19.30/21.00', 'Gr Blu 19.30/21.00', 'Rosso 19.00/20.30', 'BK + PF 15.00/17.00', '12.00/13.00 tiro'].map(k)).toEqual(['tech', 'tech', 'tech', 'tech', 'tech', 'tech']);
  });
  it('palestra e tecnici separati; Rosso/Blu in parallelo = un tecnico da 90′', () => {
    const plan = planWeek(buildGrid(nuovo, '2026-12-04')!, DEFAULT_RULES);
    expect(plan.filter((e) => e.selected).map((e) => `${e.date} ${e.start}-${e.end} ${e.group} ${e.kind}${e.rpe ? ` RPE${e.minutes}` : ''}`)).toEqual([
      '2026-12-07 15:45-16:45 U17 ECC palestra',
      '2026-12-07 16:45-18:15 U17 ECC tecnico RPE90',
      '2026-12-08 15:30-16:30 U17 ECC palestra',
      '2026-12-08 16:30-17:00 U17 ECC tecnico RPE30',
      '2026-12-09 15:45-17:15 U17 GOLD palestra',
      '2026-12-09 17:30-18:30 U17 ECC palestra',
      '2026-12-09 19:30-21:00 U17 ECC tecnico RPE90',
      '2026-12-10 15:00-17:00 U17 ECC tecnico RPE120',
      '2026-12-10 15:00-17:00 U14 tecnico',
      '2026-12-11 18:00-19:00 U17 ECC palestra',
      '2026-12-11 19:00-20:30 U17 ECC tecnico RPE90',
    ]);
  });
});

describe('orario settimanale: scritte in formati diversi', () => {
  it('pesi: GR / Gruppo + numero o lettera, PF, PESI', () => {
    for (const x of ['GR1', 'GR 2', 'Gr F', 'GR.L', 'GR-F', 'GRF', 'G1', 'Gruppo A', 'gruppo 2', 'GR F+L', 'GR1+GR2']) expect([x, kindOf(x)]).toEqual([x, 'gr']);
    for (const x of ['PF', 'pf', 'PF GR L', 'Pesi', 'PF gruppo 1']) expect([x, kindOf(x)]).toEqual([x, 'pf']);
  });
  it('tecnico: BK, gruppi a colori, niente scritto, altre parole', () => {
    for (const x of ['BK', 'bk', 'BK + PF', 'Basket', 'Rosso', 'Blu', 'Gr Rosso', 'GR BLU', 'Gruppo Rosso', 'Rossi', 'Bianchi', 'Neri', '', 'tiro', 'Grandi'])
      expect([x, kindOf(x)]).toEqual([x, 'tech']);
    expect(kindOf('IND')).toBe('ind');
  });
  it('scritta dopo l\'orario', () => {
    expect(parseCell(['15.45/16.45 GR F', '16.45/18.15 BK', '12.00/13.00 tiro', 'Palestra A'])).toEqual([
      { start: '15:45', end: '16:45', prefix: '', note: 'GR F', kind: 'gr', venue: 'Palestra A' },
      { start: '16:45', end: '18:15', prefix: '', note: 'BK', kind: 'tech', venue: 'Palestra A' },
      { start: '12:00', end: '13:00', prefix: '', note: 'tiro', kind: 'tech', venue: 'Palestra A' },
    ]);
  });
  it('nomi delle squadre in varianti diverse', () => {
    for (const x of ['U17 ECC', 'u17 ecc', 'U17  Ecc.', 'Under 17 Eccellenza', 'U 17 ECCELLENZA']) expect(labelKey(x)).toBe('U17 ECC');
    expect(labelKey('SERIE C U19ECC')).toBe('SERIE C U19ECC');
    expect(ruleFor(DEFAULT_RULES, 'Under 17 Eccellenza')).toEqual(DEFAULT_RULES['U17 ECC']);
    expect(ruleFor({ 'U17 ECCELLENZA': { mode: 'gym' } }, 'U17 Ecc')).toEqual({ mode: 'gym' });
    expect(ruleFor(DEFAULT_RULES, 'U17 SILVER')).toBeUndefined();
  });
});

describe('calendario del telefono (.ics)', () => {
  const ev = (p: Partial<ScheduleEvent>): ScheduleEvent => ({ teamId: 1, week: '2026-11-30', date: '2026-12-01', start: '18:15', end: '20:00', group: 'U17 ECC', kind: 'tecnico', venue: 'Campo 1', detail: '18.15/20.00', minutes: 105, rpe: true, createdAt: 0, updatedAt: 0, ...p });
  const both = [ev({}), ev({ kind: 'palestra', rpe: false, start: '15:30', end: '17:00', detail: 'GR1, GR2' })];
  const ics = eventsToIcs(both);
  const events = (s: string) => s.split('BEGIN:VEVENT').slice(1);
  it('solo le mie sedute (senza RPE), con avviso 30 minuti prima', () => {
    expect(calendarEvents(both)).toHaveLength(1);
    expect(events(ics)).toHaveLength(1);
    expect(ics).toContain('SUMMARY:U17 ECC · Palestra');
    expect(ics).toContain('DTSTART:20261201T153000');
    expect(ics).toContain('DTEND:20261201T170000');
    expect(ics).toContain('LOCATION:Campo 1');
    expect(ics).toContain('DESCRIPTION:GR1\\, GR2');
    expect(ics).toContain('TRIGGER:-PT30M');
    expect(ics.match(/BEGIN:VALARM/g)).toHaveLength(1);
  });
  it('gli allenamenti tecnici con RPE non vanno nel calendario (arriva la notifica)', () => {
    expect(ics).not.toContain('U17 ECC · Allenamento');
    expect(ics).not.toContain('Manda RPE');
    expect(events(eventsToIcs([ev({})]))).toHaveLength(0);
  });
  it('altre sedute senza RPE (es. U14 tecnico) vanno nel calendario', () => {
    const u14 = eventsToIcs([ev({ group: 'U14', rpe: false, start: '15:00', end: '17:00' })]);
    expect(u14).toContain('SUMMARY:U14 · Allenamento');
    expect(u14).toContain('TRIGGER:-PT30M');
  });
});
