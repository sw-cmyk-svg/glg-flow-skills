#!/usr/bin/env node
// tools/rollup-period.mjs — P11 operator CLI.
//
// Rolls the aggregate weekly CSVs GF already takes (weekly_funnel / weekly_retention /
// weekly_revenue, or any metric-id-keyed weekly table) up to month / quarter / year /
// a custom range, with k-anon recomputed at the period grain — so a monthly read never
// depends on the model adding up weeks by hand. Code does the arithmetic; the
// playbooks read the result.
//
//   node tools/rollup-period.mjs --in weekly_funnel.csv --period month
//   node tools/rollup-period.mjs --in weekly_funnel.csv --period quarter --compare prev
//   node tools/rollup-period.mjs --in weekly_revenue.csv --period custom --start 2026-W05 --end 2026-W16
//   node tools/rollup-period.mjs --in weekly_kpis.csv --key iso_week --kinds new_signups=sum,unique_visitors=distinct
//   node tools/rollup-period.mjs --native --in monthly_funnel_export.csv --period month --compare prev
//
// Weekly user columns are never summed into a period total (a person active in three
// weeks would count three times): a period reports them as `<col>_avg_per_week`.
// Distinct people per month / quarter come only from a NATIVE period export — the
// analytics tool counting unique users over the period itself. `--native` takes such
// an export as-is, checks its shape, applies k-anon and computes comparisons; it never
// re-sums it.
//
// Output: the period CSV on stdout; notes (what each column now means) on stderr.
// Aggregates only (HR2): an identifier-looking column is refused outright.

import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rollupAndGuard, rollup, comparePeriods, floorUnitsOf } from '../adapters/_shared/rollup.mjs';
import { MIN_COHORT_DEFAULT_K, applyMinCohort } from '../adapters/_shared/min-cohort-guard.mjs';

const IDENTIFIER_RE = /(^|_)(user|visitor|customer|account|player|member|device|session|anonymous|distinct)_?id$|^id$|email|phone|ip_?address|^name$|first_name|last_name/i;
const META = ['period', 'period_start', 'period_end', 'floor_units', 'expected_units', 'partial'];

export function parseCsv(text) {
  if (text.includes('"')) throw new Error('quoted CSV fields are not supported — export plain aggregate CSV');
  const lines = text.trim().split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length < 1) throw new Error('empty CSV');
  const header = lines[0].split(',').map((h) => h.trim());
  const rows = lines.slice(1).map((l, i) => {
    const cells = l.split(',');
    if (cells.length !== header.length) throw new Error(`row ${i + 2}: ${cells.length} cells, header has ${header.length}`);
    return Object.fromEntries(header.map((h, j) => [h, cells[j].trim()]));
  });
  return { header, rows };
}

// What a column counts, read from its name (spec `count_basis`): people, visits,
// actions, or money. Only people are distinct; the rest are additive.
const PEOPLE_RE = /(_users|purchasers|buyers|customers|players|accounts|members)$/;
const SESSION_RE = /(^|_)sessions($|_)/;
const EVENT_RE = /(_events|_count|orders)$/;
const MONEY_RE = /revenue|value|amount|spend|ggr|turnover|gmv/;
const COHORT_COUNT_RE = /^(cohort_size|.*_retained)$/;

/** count basis of a column by naming convention: user | session | event | amount | null. */
export function basisOf(h) {
  if (COHORT_COUNT_RE.test(h) || PEOPLE_RE.test(h)) return 'user';
  if (SESSION_RE.test(h)) return 'session';
  if (EVENT_RE.test(h)) return 'event';
  if (MONEY_RE.test(h)) return 'amount';
  return null;
}

/** Rollup kind of a column by naming convention, or null when it can't be told. */
function inferKind(h) {
  const b = basisOf(h);
  if (!b) return null;
  return b === 'user' && !COHORT_COUNT_RE.test(h) ? 'distinct' : 'sum';
}

const NEEDS_PEOPLE = (what) => new Error(`${what} has no people column for the privacy check — 50 sessions or events can be one person. Add a *_users column (people reached) or pass --no-k to waive the check.`);

/**
 * Recognise the three GF table shapes; anything else needs --key + --kinds.
 * Returns { keyField, columns, baseField, basis }.
 */
export function detectTable(header, { key, kinds, requireBase = true } = {}) {
  const ids = header.filter((h) => IDENTIFIER_RE.test(h));
  if (ids.length) throw new Error(`refusing identifier-like column(s): ${ids.join(', ')} — GF takes aggregates only (HR2)`);
  const has = (c) => header.includes(c);
  let keyField, columns, baseField, basis;
  if (kinds) {
    keyField = key ?? header[0];
    columns = kinds;
    // the privacy base must count people: a distinct column, else a people-named sum
    baseField = Object.keys(kinds).find((c) => kinds[c] === 'distinct')
      ?? Object.keys(kinds).find((c) => kinds[c] === 'sum' && basisOf(c) === 'user');
    basis = 'declared_kinds';
  } else if (has('cohort_week') && has('cohort_size')) {
    keyField = 'cohort_week';
    columns = Object.fromEntries(header.filter((h) => h !== keyField).map((h) => [h, 'sum']));
    baseField = 'cohort_size';
    basis = 'weekly_cohorts_pooled';
  } else if (has('iso_week') && has('revenue_usd')) {
    keyField = 'iso_week';
    columns = {};
    for (const h of header.filter((x) => x !== keyField)) {
      const kind = inferKind(h);
      if (!kind) throw new Error(`revenue table column "${h}": unknown — pass --kinds`);
      columns[h] = kind;
    }
    baseField = columns.purchasers ? 'purchasers' : Object.keys(columns).find((c) => columns[c] === 'distinct');
    basis = 'weekly_rollup';
  } else if (has('iso_week')) {
    keyField = 'iso_week';
    const cols = header.filter((h) => h !== keyField);
    const unknown = cols.filter((h) => !['user', 'session', 'event'].includes(basisOf(h)));
    if (unknown.length) throw new Error(`funnel column(s) ${unknown.join(', ')} are not *_users / *_sessions / *_events step counts — pass --kinds`);
    // A funnel counts ONE thing. Its first column sets it; in a session or event
    // funnel, *_users columns are reference columns (people reached), not steps.
    const funnelBasis = basisOf(cols[0]);
    const off = cols.filter((h) => basisOf(h) !== funnelBasis && !(funnelBasis !== 'user' && basisOf(h) === 'user'));
    if (off.length) {
      throw new Error(`a funnel counts one thing: ${cols[0]} counts ${funnelBasis}s but ${off.join(', ')} count${off.length === 1 ? 's' : ''} ${[...new Set(off.map(basisOf))].join('/')}s — split them into separate tables`);
    }
    columns = Object.fromEntries(cols.map((h) => [h, inferKind(h)]));
    baseField = cols.find((h) => basisOf(h) === 'user');
    basis = 'weekly_rollup';
    if (requireBase && !baseField) throw NEEDS_PEOPLE(`this ${funnelBasis} funnel`);
    return { keyField, columns, baseField, basis, funnelBasis, references: funnelBasis === 'user' ? [] : cols.filter((h) => basisOf(h) === 'user') };
  } else {
    throw new Error('unrecognised table: expected iso_week or cohort_week as the key — pass --key and --kinds');
  }
  if (!header.includes(keyField)) throw new Error(`key column "${keyField}" not in header`);
  for (const c of Object.keys(columns)) if (!header.includes(c) && columns[c] !== 'ratio') throw new Error(`declared column "${c}" not in header`);
  if (requireBase && !baseField) throw NEEDS_PEOPLE('this table');
  return { keyField, columns, baseField, basis };
}

const NATIVE_KEYS = {
  month: /^\d{4}-(0[1-9]|1[0-2])$/,
  quarter: /^\d{4}-Q[1-4]$/,
  year: /^\d{4}$/
};

/**
 * A NATIVE period export: the source counted each period itself, so a people
 * column is distinct people over the period. Key column: `period`, or the period
 * name (`month` / `quarter` / `year`), or `cohort_<period>` for a cohort table.
 */
export function detectNativeTable(header, period, kinds, requireBase = true) {
  if (!NATIVE_KEYS[period]) throw new Error('--native supports --period month | quarter | year');
  const ids = header.filter((h) => IDENTIFIER_RE.test(h));
  if (ids.length) throw new Error(`refusing identifier-like column(s): ${ids.join(', ')} — GF takes aggregates only (HR2)`);
  const keyField = header[0];
  if (![`period`, period, `cohort_${period}`].includes(keyField)) {
    throw new Error(`native ${period} export: first column must be period, ${period} or cohort_${period} (got "${keyField}")`);
  }
  const columns = {};
  for (const h of header.slice(1)) {
    const kind = kinds?.[h] ?? inferKind(h);
    if (!kind) throw new Error(`native export column "${h}": unknown kind — pass --kinds`);
    columns[h] = kind;
  }
  const cohort = keyField.startsWith('cohort_');
  const baseField = cohort ? 'cohort_size' : Object.keys(columns).find((c) => columns[c] === 'distinct');
  if (cohort && !(baseField in columns)) throw new Error('native cohort export needs a cohort_size column');
  if (requireBase && !baseField) throw NEEDS_PEOPLE('this native export');
  return { keyField, columns, baseField, basis: cohort ? `native_${period}_cohorts` : `native_${period}_distinct` };
}

function runNative(argv, period, rows, header, k, guardOn) {
  const t = detectNativeTable(header, period, parseKinds(arg(argv, '--kinds')), guardOn);
  const seen = new Set();
  const periodRows = rows.map((r) => {
    const key = r[t.keyField];
    if (!NATIVE_KEYS[period].test(key)) throw new Error(`"${key}" is not a ${period} key (${period === 'month' ? 'YYYY-MM' : period === 'quarter' ? 'YYYY-Qn' : 'YYYY'})`);
    if (seen.has(key)) throw new Error(`duplicate period "${key}"`);
    seen.add(key);
    const out = { period: key };
    for (const c of Object.keys(t.columns)) out[c] = r[c] === '' ? null : Number(r[c]);
    return out;
  }).sort((a, b) => (a.period < b.period ? -1 : 1));

  // The tool cannot see whether the export's last period was complete: say so,
  // or mark it from --data-through (the last date the export covers).
  const through = arg(argv, '--data-through');
  const notes = [];
  if (through) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(through)) throw new Error('--data-through must be YYYY-MM-DD');
    for (const r of periodRows) {
      const days = floorUnitsOf(r.period, 'day', period);
      r.partial = days[days.length - 1] > through;
    }
  } else {
    notes.push('Native export: the tool cannot tell whether the last period is complete — pass --data-through YYYY-MM-DD, or treat the latest period as possibly partial.');
  }
  const guarded = guardOn
    ? applyMinCohort(periodRows, { k, baseField: t.baseField, protect: Object.keys(t.columns) })
    : { rows: periodRows, suppressed: 0 };
  if (t.basis.endsWith('_distinct')) {
    notes.unshift(`Native ${period} export: people columns are distinct people over each ${period}, counted by the source. Exact; compare them directly.`);
  } else {
    notes.unshift(`Native ${period} cohorts: each row is one ${period}'s signup cohort as the source defined it. Check which retention window each *_retained column uses.`);
  }
  return { t, rows: guarded.rows, suppressed: guarded.suppressed, notes, columns: t.columns };
}

/** What each column counts, said in words, so a per-session number is never read as per-user. */
function countBasisNotes(t, cols, period, floor, native) {
  const notes = [];
  if (t.funnelBasis && t.funnelBasis !== 'user') {
    notes.push(`This funnel counts ${t.funnelBasis}s, not people: step-to-step conversion is per ${t.funnelBasis}.${t.references?.length ? ` ${t.references.join(', ')}: people reached — a reference for the privacy check, not a funnel step.` : ''} Never compare it with a per-user funnel.`);
  }
  const additive = cols.filter((c) => ['session', 'event'].includes(basisOf(c)));
  if (additive.length && period !== floor) {
    notes.push(`${additive.join(', ')}: true ${period} totals (each ${[...new Set(additive.map(basisOf))].join(' / ')} counted once, in the ${native ? period : floor} it started).`);
  }
  const people = cols.some((c) => basisOf(c) === 'user' && !COHORT_COUNT_RE.test(c));
  if (people && (additive.length || cols.some((c) => basisOf(c) === 'amount')) && period !== floor && !native) {
    notes.push(`Per-user rates: a ${period} total ÷ a *_avg_per_${floor} column is NOT per user per ${period}. Divide the total by floor_units first — that gives per user per ${floor}. Per user per ${period} needs a native ${period} export of unique users.`);
  }
  return notes;
}

function parseKinds(s) {
  if (!s) return null;
  const out = {};
  for (const pair of s.split(',')) {
    const [c, k] = pair.split('=').map((x) => x.trim());
    if (!c || !k) throw new Error(`--kinds: bad entry "${pair}" (want column=kind)`);
    if (k.startsWith('ratio:')) {
      const [num, den] = k.slice(6).split('/');
      out[c] = { kind: 'ratio', numerator: num, denominator: den };
    } else out[c] = k;
  }
  return out;
}

const cell = (v) => (v === null || v === undefined ? '' : Array.isArray(v) ? v.join(';') : typeof v === 'number' && !Number.isInteger(v) ? String(+v.toFixed(6)) : String(v));

function toCsv(header, rows) {
  return [header.join(','), ...rows.map((r) => header.map((h) => cell(r[h])).join(','))].join('\n') + '\n';
}

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
}

/** Pure entry point (tests call this). Returns { stdout, stderr, code }. */
export function runRollupCli(argv, { readFile = (p) => readFileSync(p, 'utf8') } = {}) {
  try {
    const input = arg(argv, '--in');
    const period = arg(argv, '--period');
    if (!input || !period) throw new Error('usage: --in <weekly.csv> --period month|quarter|year|custom|week [--start --end] [--compare prev|yoy] [--k N | --no-k] [--key col --kinds a=sum,b=distinct,c=ratio:a/b] | --native --in <monthly_export.csv> --period month|quarter|year [--data-through YYYY-MM-DD]');
    const floor = arg(argv, '--floor') ?? 'week';
    const compare = arg(argv, '--compare');
    if (compare && compare !== 'prev' && compare !== 'yoy') throw new Error('--compare must be prev or yoy');
    if (compare && period === 'custom') throw new Error('--compare needs a calendar period, not custom');
    const kRaw = arg(argv, '--k');
    const k = kRaw === undefined ? MIN_COHORT_DEFAULT_K : Number(kRaw);
    if (!Number.isInteger(k) || k < 1) throw new Error('--k must be a positive integer');
    const guardOn = !argv.includes('--no-k');

    const { header, rows } = parseCsv(readFile(input));
    const native = argv.includes('--native');
    let t, res;
    if (native) {
      res = runNative(argv, period, rows, header, k, guardOn);
      t = res.t;
    } else {
      t = detectTable(header, { key: arg(argv, '--key'), kinds: parseKinds(arg(argv, '--kinds')), requireBase: guardOn });
      const range = period === 'custom' ? { start: arg(argv, '--start'), end: arg(argv, '--end') } : undefined;
      const opts = { floor, period, keyField: t.keyField, columns: t.columns, range };
      res = guardOn
        ? rollupAndGuard(rows, opts, { baseField: t.baseField, k })
        : { ...rollup(rows, opts), suppressed: 0 };
    }
    const notes = [...res.notes];
    if (t.basis === 'weekly_cohorts_pooled' && period !== floor) {
      const windows = header.filter((h) => /_retained$/.test(h));
      notes.unshift(`Cohort rows: weekly signup cohorts grouped by ${period} and pooled (exact — a person joins one cohort, and every window is measured from each person's own signup). ${windows.join(' / ')} ÷ cohort_size = that window's retention of the ${period}'s signups: week_1 = days 7–13, week_4 = days 28–34, month_1 = days 30–59. A period holding a cohort too young for a window shows blank (never a pool of the matured cohorts only).`);
      if (!windows.includes('month_1_retained')) notes.push('No month_1_retained column: month-1 retention (active days 30–59 after signup) needs that column in the weekly retention export.');
    }
    notes.push(...countBasisNotes(t, Object.keys(t.columns), period, floor, native));
    if (!guardOn) notes.push('k-anon floor WAIVED (--no-k): small periods pass unsuppressed.');
    if (res.suppressed) notes.push(`${res.suppressed} period(s) below k=${k} on ${t.baseField}: values suppressed.`);
    const partial = res.rows.filter((r) => r.partial).map((r) => r.period);
    if (partial.length) notes.push(`Partial period(s), not complete: ${partial.join(', ')} — do not read them as full periods.`);

    let stdout;
    if (compare) {
      const deltas = comparePeriods(res.rows, { period, columns: res.columns, mode: compare });
      stdout = toCsv(['period', 'compare_to', 'mode', 'column', 'kind', 'current', 'previous', 'abs_change', 'rel_change', 'per_unit_rel_change', 'flags'], deltas);
      if (deltas.length === 0) notes.push(`No ${compare === 'yoy' ? 'year-earlier' : 'previous'} period in the input to compare against.`);
    } else {
      const valueCols = Object.keys(res.columns);
      const extra = ['sub_k_units', 'missing_units', 'incomplete_columns', '_cohort_suppressed'].filter((c) => res.rows.some((r) => c in r));
      const showBasis = native || period !== floor;
      const out = res.rows.map((r) => ({ ...r, basis: showBasis ? t.basis : '' }));
      const meta = native ? ['period', ...(res.rows.some((r) => 'partial' in r) ? ['partial'] : [])] : META;
      const cols = [...meta, ...valueCols, ...(showBasis ? ['basis'] : []), ...extra];
      stdout = toCsv(cols, out);
    }
    const stderr = [`# ${path.basename(input)} → ${period}${compare ? ` (${compare} comparison)` : ''}`, ...notes.map((n) => `- ${n}`)].join('\n') + '\n';
    return { stdout, stderr, code: 0 };
  } catch (e) {
    return { stdout: '', stderr: `rollup-period: ${e.message}\n`, code: 1 };
  }
}

// Main-module check on real paths, so a symlinked skills folder (or macOS /tmp →
// /private/tmp) still runs the CLI instead of exiting silently.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(path.resolve(process.argv[1]))) {
  const { stdout, stderr, code } = runRollupCli(process.argv.slice(2));
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exit(code);
}
