/**
 * Divide uno script SQL in parti da eseguire una dopo l'altra, tagliando solo tra un comando e l'altro
 * (mai dentro una funzione). Serve perché incollando dal telefono un testo lungo si ferma a 20.000 caratteri.
 */
export const SQL_PART_MAX = 15_000;

/** Posizioni (inizio riga) dove si può tagliare: riga vuota, fuori da blocchi $$…$$, dopo un comando chiuso da ";". */
function cutPoints(sql: string): number[] {
  const cuts: number[] = [];
  let tag: string | null = null;
  let closed = true; // l'ultimo comando è terminato con ";"
  let pos = 0;
  for (const line of sql.split('\n')) {
    const start = pos;
    pos += line.length + 1;
    const code: string = tag ? line : line.replace(/--.*$/, '');
    if (!tag && line.trim() === '' && closed) cuts.push(start);
    for (const m of code.matchAll(/\$[A-Za-z_]*\$/g)) {
      const t: string = m[0];
      if (tag == null) tag = t;
      else if (t === tag) tag = null;
    }
    if (!tag) {
      const t = line.replace(/--.*$/, '').trim();
      if (t) closed = t.endsWith(';');
    }
  }
  return cuts;
}

export function sqlParts(sql: string, max = SQL_PART_MAX): string[] {
  if (sql.length <= max) return [sql];
  const cuts = cutPoints(sql);
  const parts: string[] = [];
  let from = 0;
  while (sql.length - from > max) {
    const fit = cuts.filter((c) => c > from && c - from <= max);
    const to = fit.length ? fit[fit.length - 1] : cuts.find((c) => c > from);
    if (to == null) break;
    parts.push(sql.slice(from, to));
    from = to;
  }
  parts.push(sql.slice(from));
  return parts;
}
