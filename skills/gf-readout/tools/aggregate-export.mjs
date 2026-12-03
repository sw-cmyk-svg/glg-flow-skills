// tools/aggregate-export.mjs — P12 shared input guard for the compute CLIs.
//
// compute-breakdown and compute-paths take the CSV a client exported after
// running a generated template in their own warehouse. That file must be an
// aggregate in the normalized shape and nothing else, so a row-level export can
// never be fed in by mistake: an identifier-looking column, or any column the
// shape does not name, refuses the whole file (fail-closed, HARD-RULE 2).

import { isPiiColumn } from '../adapters/_shared/pii-columns.mjs';

const ID_HEADER_RE = /(^|_)(id|uuid|guid)$|pseudo_id|^uid$|^unit$/i;

/** Parse a CSV with optional double-quoted fields (BigQuery quotes values with commas). */
export function parseCsv(text) {
  const records = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = String(text).replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((c) => c !== '')) records.push(row);
      row = [];
    } else field += ch;
  }
  if (quoted) throw new Error('unterminated quoted field');
  row.push(field);
  if (row.some((c) => c !== '')) records.push(row);
  if (records.length === 0) throw new Error('empty CSV');
  const header = records[0].map((h) => h.trim());
  const rows = records.slice(1).map((cells, i) => {
    if (cells.length !== header.length) throw new Error(`row ${i + 2} has ${cells.length} cells, the header has ${header.length}`);
    return Object.fromEntries(header.map((h, j) => [h, cells[j].trim()]));
  });
  return { header, rows };
}

/**
 * Refuse any header that is not exactly an aggregate shape. `shapes` lists the
 * accepted column sets: { required: [...], optional: [...] }. Returns the shape
 * that matched.
 */
export function guardAggregateHeader(header, shapes) {
  const ids = header.filter((h) => isPiiColumn(h) || ID_HEADER_RE.test(h));
  if (ids.length) {
    throw new Error(`refusing identifier-like column(s): ${ids.join(', ')} — this takes the aggregate a template produced, never user-level rows (HARD-RULE 2)`);
  }
  const dup = header.find((h, i) => header.indexOf(h) !== i);
  if (dup) throw new Error(`duplicate column "${dup}"`);
  for (const shape of shapes) {
    const allowed = new Set([...shape.required, ...(shape.optional ?? [])]);
    if (shape.required.every((c) => header.includes(c)) && header.every((c) => allowed.has(c))) return shape;
  }
  const want = shapes.map((s) => [...s.required, ...(s.optional ?? []).map((c) => `[${c}]`)].join(',')).join('  or  ');
  throw new Error(`not a normalized aggregate export — header is "${header.join(',')}", expected ${want}`);
}

/** A whole, non-negative count, or null for a blank cell (withheld at source). */
export function countOf(v, what) {
  if (v === '' || v == null || /^null$/i.test(v)) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${what}: "${v}" is not a whole, non-negative count`);
  return n;
}

export function boolOf(v) {
  return /^(true|1|yes)$/i.test(String(v ?? '').trim());
}
