import { describe, expect, it } from 'vitest';
import schemaSql from '../../../supabase/schema.sql?raw';
import { SQL_PART_MAX, sqlParts } from './sqlParts';

describe('script SQL in parti', () => {
  const sql = schemaSql;

  it('schema.sql: parti brevi, nessun taglio dentro una funzione, niente perso', () => {
    const parts = sqlParts(sql);
    expect(parts.join('')).toBe(sql);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(SQL_PART_MAX);
      // ogni parte ha i blocchi $$ chiusi
      expect((p.match(/\$\$/g) ?? []).length % 2).toBe(0);
      expect((p.match(/\$do\$/g) ?? []).length % 2).toBe(0);
    }
  });

  it('script corto: una parte sola', () => {
    expect(sqlParts('select 1;\n')).toEqual(['select 1;\n']);
  });

  it('non taglia dentro $$ né a metà comando', () => {
    const body = 'create function f() returns int language sql as $$\n\nselect 1;\n\nselect 2;\n$$;\n\n';
    const parts = sqlParts(`${body}select\n\n1;\n\n${body}`, 60);
    expect(parts.join('')).toBe(`${body}select\n\n1;\n\n${body}`);
    for (const p of parts) expect((p.match(/\$\$/g) ?? []).length % 2).toBe(0);
    expect(parts.some((p) => /^select\n\n1;/.test(p.trim()) || p.includes('select\n\n1;'))).toBe(true);
  });
});
