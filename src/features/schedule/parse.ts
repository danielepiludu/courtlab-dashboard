/**
 * Orario settimanale della società (PDF a griglia: squadre in riga, giorni in colonna).
 * Funzioni pure: dal testo del PDF (con posizioni e linee della griglia) agli impegni della settimana.
 */

/** Testo del PDF: x, y = angolo in basso a sinistra (coordinate PDF, y cresce verso l'alto). */
export interface PdfText {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface PdfExtract {
  items: PdfText[];
  /** linee orizzontali della griglia (y) */
  hLines: number[];
}

export interface ScheduleGrid {
  /** date ISO dei 7 giorni (lunedì → domenica); null se non leggibile */
  dates: (string | null)[];
  rows: { label: string; cells: string[][] }[];
}

export type SlotKind = 'gr' | 'pf' | 'tech' | 'ind';
export interface Slot {
  start: string;
  end: string;
  /** "GR1", "BK", "Rosso"… ('' se solo l'orario) */
  prefix: string;
  /** testo dopo l'orario, es. "tiro" */
  note?: string;
  kind: SlotKind;
  venue: string;
}

export type RuleMode = 'all' | 'gym' | 'pick' | 'none';
export interface TeamRule {
  mode: RuleMode;
  /** promemoria RPE alla fine degli allenamenti tecnici */
  rpe?: boolean;
  /** 'pick': preseleziona la seduta in questo impianto e di almeno questi minuti */
  pickVenue?: string;
  pickMinMinutes?: number;
}
export type ScheduleRules = Record<string, TeamRule>;

export interface PlannedEvent {
  key: string;
  date: string;
  start: string;
  end: string;
  /** riga dell'orario (squadra) */
  group: string;
  kind: 'palestra' | 'tecnico';
  venue: string;
  /** dettaglio dall'orario, es. "GR2 15.30/16.15 · GR1 16.15/17.00" */
  detail: string;
  /** durata per il carico (in un tecnico a gruppi, es. Rosso/Blu, quella del singolo gruppo) */
  minutes: number;
  rpe: boolean;
  selected: boolean;
}

const DAYS = ['lunedi', 'martedi', 'mercoledi', 'giovedi', 'venerdi', 'sabato', 'domenica'];
const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
const upper = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
/**
 * Etichetta della squadra normalizzata per abbinare le regole: maiuscole, spazi singoli e varianti
 * comuni ricondotte a una ("Under 17 Eccellenza", "U 17 Ecc." → "U17 ECC").
 */
export const labelKey = (s: string) =>
  upper(s)
    .replace(/[._]/g, ' ')
    .replace(/\bUNDER\s*(\d{2})\b/g, 'U$1')
    .replace(/\bU\s+(\d{2})\b/g, 'U$1')
    .replace(/\bECCELLENZA\b/g, 'ECC')
    .replace(/\s+/g, ' ')
    .trim();
/** Regola di una riga dell'orario (anche se salvata con una variante dell'etichetta). */
export const ruleFor = (rules: ScheduleRules, label: string): TeamRule | undefined => {
  const k = labelKey(label);
  return rules[k] ?? Object.entries(rules).find(([key]) => labelKey(key) === k)?.[1];
};

const pad = (n: number) => String(n).padStart(2, '0');
const toMin = (hhmm: string) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(3, 5);
export const minutesBetween = (a: string, b: string) => toMin(b) - toMin(a);

/** Anno di una data "gg/mm" senza anno: quello che la rende più vicina a oggi. */
function isoFromDayMonth(d: number, m: number, today: string): string {
  const y0 = +today.slice(0, 4);
  const t = Date.UTC(y0, +today.slice(5, 7) - 1, +today.slice(8, 10));
  let best = '';
  let bestDiff = Infinity;
  for (const y of [y0 - 1, y0, y0 + 1]) {
    const diff = Math.abs(Date.UTC(y, m - 1, d) - t);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = `${y}-${pad(m)}-${pad(d)}`;
    }
  }
  return best;
}
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Ricostruisce la griglia: colonne dai nomi dei giorni, righe dalle linee orizzontali del PDF. */
export function buildGrid(ex: PdfExtract, today: string): ScheduleGrid | null {
  const items = ex.items.filter((i) => i.str.trim());
  const cx = (i: PdfText) => i.x + i.w / 2;
  const cy = (i: PdfText) => i.y + i.h / 2;
  // intestazione: i 7 giorni
  const heads = DAYS.map((d) => items.find((i) => norm(i.str) === d));
  if (heads.some((h) => !h)) return null;
  const cols = heads.map((h) => cx(h!));
  const colW = (cols[6] - cols[0]) / 6;
  const labelMaxX = cols[0] - colW / 2;
  const headY = Math.min(...heads.map((h) => cy(h!)));
  const colOf = (i: PdfText) => {
    const c = cx(i);
    if (c < labelMaxX) return -1;
    let best = 0;
    for (let k = 1; k < 7; k++) if (Math.abs(cols[k] - c) < Math.abs(cols[best] - c)) best = k;
    return best;
  };

  // date "gg/mm" sotto i giorni
  const dates: (string | null)[] = Array(7).fill(null);
  for (const i of items) {
    const m = /^(\d{1,2})\/(\d{1,2})$/.exec(i.str.trim());
    if (m && cy(i) <= headY + 1 && cy(i) > headY - 40) {
      const k = colOf(i);
      if (k >= 0) dates[k] = isoFromDayMonth(+m[1], +m[2], today);
    }
  }
  // giorni mancanti: dal primo noto
  const known = dates.findIndex((d) => d);
  if (known < 0) return null;
  for (let k = 0; k < 7; k++) if (!dates[k]) dates[k] = addDays(dates[known]!, k - known);
  const dateRowY = Math.min(...items.filter((i) => /^\d{1,2}\/\d{1,2}$/.test(i.str.trim())).map(cy), headY);

  // corpo: testi sotto le date
  const body = items.filter((i) => cy(i) < dateRowY - 3);
  const labels = body.filter((i) => colOf(i) === -1);
  if (!labels.length) return null;

  // fasce delle righe: linee orizzontali sotto l'intestazione; se mancano, punti medi tra le etichette
  let bands: { top: number; bottom: number }[];
  const lines = [...new Set(ex.hLines.map((y) => Math.round(y * 2) / 2))].filter((y) => y < dateRowY).sort((a, b) => b - a);
  const merged = lines.filter((y, k) => k === 0 || lines[k - 1] - y > 3);
  if (merged.length >= 2) {
    bands = merged.slice(0, -1).map((top, k) => ({ top, bottom: merged[k + 1] }));
  } else {
    const centers = [...new Set(labels.map((l) => Math.round(cy(l))))].sort((a, b) => b - a);
    bands = centers.map((c, k) => ({ top: k ? (centers[k - 1] + c) / 2 : dateRowY - 3, bottom: k < centers.length - 1 ? (c + centers[k + 1]) / 2 : -Infinity }));
  }

  // testo di una cella: righe dall'alto, frammenti sulla stessa riga uniti
  const toLines = (xs: PdfText[]) => {
    const sorted = [...xs].sort((a, b) => cy(b) - cy(a) || a.x - b.x);
    const out: { y: number; parts: PdfText[] }[] = [];
    for (const t of sorted) {
      const last = out[out.length - 1];
      if (last && Math.abs(last.y - cy(t)) < 2) last.parts.push(t);
      else out.push({ y: cy(t), parts: [t] });
    }
    return out.map((l) => l.parts.sort((a, b) => a.x - b.x).map((p) => p.str.trim()).join(' ').replace(/\s+/g, ' '));
  };

  const rows: ScheduleGrid['rows'] = [];
  for (const b of bands) {
    const inside = body.filter((i) => cy(i) <= b.top && cy(i) > b.bottom);
    const label = toLines(inside.filter((i) => colOf(i) === -1)).join(' ').trim();
    if (!label) continue;
    const cells = Array.from({ length: 7 }, (_, k) => toLines(inside.filter((i) => colOf(i) === k)));
    rows.push({ label, cells });
  }
  return rows.length ? { dates, rows } : null;
}

const TIME = /(\d{1,2})[.:](\d{2})\s*[/\-–]\s*(\d{1,2})[.:](\d{2})/;
const hm = (h: string, m: string) => `${pad(+h)}:${m}`;
/** Colori dei gruppi dell'allenamento tecnico (squadra divisa in due: Rosso/Blu…). */
const COLOR = /\b(ROSS[OIA]|BLU|BIANC(O|HI)|NER[OI]|VERD[EI]|GIALL[OI]|ARANCIO(NE|NI)?|VIOLA|GRIGI|GRIGIO|AZZURR[OI]|CELESTI?)\b/;
/**
 * Tipo di blocco dalla scritta accanto all'orario (senza dipendere dal formato esatto):
 * - tecnico: BK (anche "BK + PF"), gruppi a colori ("Rosso", "Gr Rosso", "Gruppo Blu"), niente scritto,
 *   qualsiasi altra parola ("tiro")
 * - preparazione fisica: PF o PESI ("PF", "PF GR L")
 * - pesi a gruppi: GR / Gruppo + numero o lettera ("GR1", "GR 2", "GR F", "GR.L", "Gruppo A", "G1", "GR F+L")
 * - individuale: IND (non si segna)
 */
export function kindOf(text: string): SlotKind {
  const p = upper(text).replace(/[^A-Z0-9+]+/g, ' ').trim();
  if (/^IND\b/.test(p)) return 'ind';
  if (/\bBK\b|\bBASKET\b|\bTECNIC/.test(p) || COLOR.test(p)) return 'tech';
  if (/\b(PF|PESI)\b/.test(p)) return 'pf';
  if (/^(GR|GRUPP[OI])\b|^GR?\d|^GR[A-Z]\b/.test(p)) return 'gr';
  return 'tech';
}
/** Righe che non sono impianti: partite ("Prato - DB"), orari di gara ("18.00"), sigle ("U14G"). */
const notVenue = (s: string) => /\s[-–]\s/.test(s) || /^\d{1,2}[.:]\d{2}$/.test(s) || /^U\d{2}[A-Z]?$/i.test(s) || /^U\d{2}\s+(silver|gold|ecc)/i.test(s);

/** Allenamenti di una cella (le partite si ignorano). L'impianto è la prima riga di luogo che segue. */
export function parseCell(lines: string[]): Slot[] {
  const slots: (Slot & { at: number })[] = [];
  const venues: { at: number; name: string }[] = [];
  lines.forEach((line, at) => {
    const m = TIME.exec(line);
    if (m) {
      const prefix = line.slice(0, m.index).trim();
      const note = line.slice(m.index + m[0].length).trim();
      const start = hm(m[1], m[2]);
      const end = hm(m[3], m[4]);
      // la scritta può stare prima dell'orario ("GR F 15.45/16.45") o dopo ("15.45/16.45 GR F")
      if (toMin(end) > toMin(start)) slots.push({ start, end, prefix, ...(note && { note }), kind: kindOf(prefix || note), venue: '', at });
      return;
    }
    if (line && !notVenue(line)) venues.push({ at, name: line.replace(/([a-zA-Z])(\d)/g, '$1 $2').replace(/\s+/g, ' ').trim() });
  });
  return slots.map(({ at, ...s }) => ({ ...s, venue: (venues.find((v) => v.at > at) ?? [...venues].reverse().find((v) => v.at < at))?.name ?? '' }));
}

/** Blocchi consecutivi o sovrapposti uniti in un unico impegno. */
function chains(slots: Slot[]): Slot[][] {
  const sorted = [...slots].sort((a, b) => a.start.localeCompare(b.start));
  const out: Slot[][] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && toMin(s.start) <= Math.max(...last.map((x) => toMin(x.end)))) last.push(s);
    else out.push([s]);
  }
  return out;
}
const fmtSlot = (s: Slot) => `${s.prefix ? `${s.prefix} ` : ''}${s.start.replace(':', '.')}/${s.end.replace(':', '.')}${s.note ? ` ${s.note}` : ''}`;

export const DEFAULT_RULES: ScheduleRules = {
  'U17 ECC': { mode: 'all', rpe: true },
  'U17 GOLD': { mode: 'gym' },
  U14: { mode: 'pick', pickMinMinutes: 120 },
};

/**
 * Impegni della settimana per le squadre con una regola:
 * - 'all': palestra (GR/PF, blocchi consecutivi uniti) + tecnici (BK, Rosso/Blu, solo orario); RPE sui tecnici
 * - 'gym': solo palestra (GR/PF)
 * - 'pick': tutti gli allenamenti proposti, preselezionato quello nell'impianto e della durata indicati
 */
export function planWeek(grid: ScheduleGrid, rules: ScheduleRules): PlannedEvent[] {
  const out: PlannedEvent[] = [];
  for (const row of grid.rows) {
    const rule = ruleFor(rules, row.label);
    if (!rule || rule.mode === 'none') continue;
    row.cells.forEach((lines, day) => {
      const date = grid.dates[day];
      if (!date) return;
      const slots = parseCell(lines).filter((s) => s.kind !== 'ind');
      const gym = chains(slots.filter((s) => s.kind === 'gr' || s.kind === 'pf'));
      const tech = rule.mode === 'gym' ? [] : chains(slots.filter((s) => s.kind === 'tech'));
      const make = (blocks: Slot[], kind: PlannedEvent['kind']): PlannedEvent => {
        const start = blocks[0].start;
        const end = blocks.reduce((e, b) => (b.end > e ? b.end : e), blocks[0].end);
        const minutes = kind === 'tecnico' ? Math.max(...blocks.map((b) => minutesBetween(b.start, b.end))) : minutesBetween(start, end);
        const venue = [...new Set(blocks.map((b) => b.venue).filter(Boolean))].join(' / ');
        const ev: PlannedEvent = {
          key: `${labelKey(row.label)}|${date}|${start}|${kind}`,
          date,
          start,
          end,
          group: row.label,
          kind,
          venue,
          detail: blocks.map(fmtSlot).join(' · '),
          minutes,
          rpe: kind === 'tecnico' && !!rule.rpe,
          selected: true,
        };
        if (rule.mode === 'pick') {
          const v = rule.pickVenue ? norm(venue).replace(/\s/g, '').includes(norm(rule.pickVenue).replace(/\s/g, '')) : true;
          ev.selected = v && minutesBetween(start, end) >= (rule.pickMinMinutes ?? 0);
        }
        return ev;
      };
      for (const g of gym) out.push(make(g, 'palestra'));
      for (const t of tech) out.push(make(t, 'tecnico'));
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
}

/** Coppie di impegni selezionati che si sovrappongono (non si può essere in due posti). */
export function overlaps(events: PlannedEvent[]): [PlannedEvent, PlannedEvent][] {
  const sel = events.filter((e) => e.selected);
  const out: [PlannedEvent, PlannedEvent][] = [];
  for (let i = 0; i < sel.length; i++)
    for (let j = i + 1; j < sel.length; j++) {
      const a = sel[i];
      const b = sel[j];
      if (a.date === b.date && a.group !== b.group && a.start < b.end && b.start < a.end) out.push([a, b]);
    }
  return out;
}

/** Lunedì della settimana dell'orario (chiave per sostituire un orario ricaricato). */
export const weekKey = (grid: ScheduleGrid) => grid.dates[0]!;
