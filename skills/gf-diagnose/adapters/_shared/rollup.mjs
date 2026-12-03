// adapters/_shared/rollup.mjs
//
// P11 — the grain-agnostic period rollup. Every GF metric is produced at a
// declared FLOOR grain (`week` for the paste / aggregate path, `day` once a live
// connector supplies daily rows — spec/metric-spec.yaml `grain.floor`). Any
// coarser period (month / quarter / year / a custom range) is a roll-up of whole
// floor units, done here, in one place (HR4), so no playbook or model ever does
// the arithmetic by hand.
//
// The disciplines this file exists to enforce:
//   - ratios are RECOMPUTED from summed numerator ÷ summed denominator, never
//     averaged across floor units (the Simpson trap that makes MoM lie);
//   - `distinct` counts (people per floor unit) are NEVER summed into a period
//     total — a person active in three weeks would count three times. A coarser
//     period reports them as the average per floor unit (`<col>_avg_per_week`),
//     which is exact. Distinct people over the period itself can only come from
//     the source (a native period export, or the connector counting at period
//     grain); the rollup does not pretend to derive them;
//   - cohort counts pool across the disjoint floor cohorts of a period, and the
//     retention window stays the floor's (week-1 never becomes month-1);
//   - `none` metrics (medians, top-decile shares) refuse to roll;
//   - a period built on a week floor is ISO-week-composed: a week belongs to the
//     month / quarter / year its THURSDAY falls in, so counts stay exact and
//     every week lands in exactly one period;
//   - a missing floor unit makes the period `partial`, a blank cell makes the
//     period's value null — never a sum over the units that happen to be there;
//   - k-anon is recomputed on the PERIOD rows (rollupAndGuard), never inherited.
//
// Pure functions, no I/O. The operator CLI is tools/rollup-period.mjs.

import { applyMinCohort } from './min-cohort-guard.mjs';

export const FLOORS = ['day', 'week'];
export const ROLLUP_PERIODS = ['day', 'week', 'month', 'quarter', 'year', 'custom'];
const RANK = { day: 0, week: 1, month: 2, quarter: 3, year: 4 };
const DAY_MS = 86400000;

// --- calendar helpers (UTC throughout) -------------------------------------

const WEEK_RE = /^(\d{4})-W(\d{2})$/;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n, w = 2) => String(n).padStart(w, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const isoDow = (d) => d.getUTCDay() || 7; // Mon=1 … Sun=7
const addDays = (d, n) => new Date(d.getTime() + n * DAY_MS);

function thursdayOfWeek1(year) {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  return addDays(jan4, 4 - isoDow(jan4));
}

/** The ISO week key ('YYYY-Www') a UTC date belongs to. */
export function isoWeekOf(date) {
  const thu = addDays(date, 4 - isoDow(date));
  const year = thu.getUTCFullYear();
  const week = 1 + Math.floor((thu - thursdayOfWeek1(year)) / (7 * DAY_MS));
  return `${year}-W${pad(week)}`;
}

function weeksInIsoYear(year) {
  return Number(isoWeekOf(new Date(Date.UTC(year, 11, 28))).slice(6));
}

function parseDay(key) {
  const m = DAY_RE.exec(String(key));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return ymd(d) === key ? d : null;
}

/** Thursday (UTC) of an ISO week key, or null when the key is not a real ISO week. */
export function weekThursday(key) {
  const m = WEEK_RE.exec(String(key));
  if (!m) return null;
  const year = +m[1], week = +m[2];
  if (week < 1 || week > weeksInIsoYear(year)) return null;
  return addDays(thursdayOfWeek1(year), 7 * (week - 1));
}

/** The date a floor key is anchored on: the day itself, or its week's Thursday. */
function anchorOf(key, floor) {
  const d = floor === 'week' ? weekThursday(key) : parseDay(key);
  if (!d) throw new Error(`rollup: "${key}" is not a valid ${floor === 'week' ? 'ISO week (YYYY-Www)' : 'date (YYYY-MM-DD)'}`);
  return d;
}

function assertFloor(floor) {
  if (!FLOORS.includes(floor)) throw new Error(`rollup: floor must be one of ${FLOORS.join('|')}`);
}

function assertPeriod(floor, period) {
  if (!ROLLUP_PERIODS.includes(period)) throw new Error(`rollup: period must be one of ${ROLLUP_PERIODS.join('|')}`);
  if (period !== 'custom' && RANK[period] < RANK[floor]) {
    throw new Error(`rollup: cannot produce ${period} periods from a ${floor} floor — the floor is the finest grain`);
  }
}

/** The period key ('YYYY-MM' | 'YYYY-Qn' | 'YYYY' | 'YYYY-Www' | 'YYYY-MM-DD') a floor unit belongs to. */
export function periodKeyOf(key, floor, period) {
  assertFloor(floor);
  assertPeriod(floor, period);
  if (period === 'custom') throw new Error('rollup: custom periods are resolved with customRangeUnits');
  const d = anchorOf(key, floor);
  if (period === floor) return key;
  const y = d.getUTCFullYear(), mo = d.getUTCMonth();
  switch (period) {
    case 'week': return isoWeekOf(d); // day floor only
    case 'month': return `${y}-${pad(mo + 1)}`;
    case 'quarter': return `${y}-Q${Math.floor(mo / 3) + 1}`;
    case 'year': return String(y);
    default: throw new Error(`rollup: unhandled period ${period}`);
  }
}

/** Calendar span [first, last] (UTC dates) of a non-custom period key. */
function calendarSpan(periodKey, period) {
  let m;
  if (period === 'day') { const d = parseDay(periodKey); if (d) return [d, d]; }
  if (period === 'week') { const t = weekThursday(periodKey); if (t) return [addDays(t, -3), addDays(t, 3)]; }
  if (period === 'month' && (m = /^(\d{4})-(\d{2})$/.exec(periodKey)) && +m[2] >= 1 && +m[2] <= 12) {
    return [new Date(Date.UTC(+m[1], +m[2] - 1, 1)), new Date(Date.UTC(+m[1], +m[2], 0))];
  }
  if (period === 'quarter' && (m = /^(\d{4})-Q([1-4])$/.exec(periodKey))) {
    const q = +m[2] - 1;
    return [new Date(Date.UTC(+m[1], 3 * q, 1)), new Date(Date.UTC(+m[1], 3 * q + 3, 0))];
  }
  if (period === 'year' && /^\d{4}$/.test(periodKey)) {
    return [new Date(Date.UTC(+periodKey, 0, 1)), new Date(Date.UTC(+periodKey, 11, 31))];
  }
  throw new Error(`rollup: "${periodKey}" is not a valid ${period} key`);
}

/** Every floor unit a period is made of — the yardstick for `partial`. */
export function floorUnitsOf(periodKey, floor, period) {
  assertFloor(floor);
  assertPeriod(floor, period);
  if (period === floor) return [periodKey];
  const [first, last] = calendarSpan(periodKey, period);
  const units = [];
  if (floor === 'day') {
    for (let d = first; d <= last; d = addDays(d, 1)) units.push(ymd(d));
    return units;
  }
  // week floor: the ISO weeks whose Thursday falls inside the calendar span
  let thu = addDays(first, (4 - isoDow(first) + 7) % 7);
  for (; thu <= last; thu = addDays(thu, 7)) units.push(isoWeekOf(thu));
  return units;
}

/** First / last calendar day a floor unit covers. */
function unitSpan(key, floor) {
  if (floor === 'day') { const d = anchorOf(key, floor); return [d, d]; }
  const t = anchorOf(key, floor);
  return [addDays(t, -3), addDays(t, 3)];
}

/**
 * Resolve a custom range to WHOLE floor units. Under a week floor `start`/`end`
 * may be ISO weeks (inclusive) or dates — dates keep only the weeks that lie
 * fully inside, and the snapped range is reported. Under a day floor they are
 * dates (inclusive). A range smaller than one floor unit is refused.
 */
export function customRangeUnits({ start, end }, floor) {
  assertFloor(floor);
  if (!start || !end) throw new Error('rollup: a custom range needs start and end');
  let units = [];
  if (floor === 'week' && WEEK_RE.test(start) && WEEK_RE.test(end)) {
    let t = anchorOf(start, 'week');
    const last = anchorOf(end, 'week');
    for (; t <= last; t = addDays(t, 7)) units.push(isoWeekOf(t));
  } else {
    const s = parseDay(start), e = parseDay(end);
    if (!s || !e) throw new Error(`rollup: custom range bounds must be ${floor === 'week' ? 'ISO weeks or ' : ''}dates (YYYY-MM-DD)`);
    if (floor === 'day') {
      for (let d = s; d <= e; d = addDays(d, 1)) units.push(ymd(d));
    } else {
      let mon = addDays(s, (8 - isoDow(s)) % 7); // first Monday on/after start
      for (; addDays(mon, 6) <= e; mon = addDays(mon, 7)) units.push(isoWeekOf(mon));
    }
  }
  if (units.length === 0) {
    throw new Error(`rollup: custom range ${start}..${end} holds no whole ${floor} — the floor grain is the smallest range`);
  }
  const first = unitSpan(units[0], floor)[0], last = unitSpan(units[units.length - 1], floor)[1];
  const effective = { start: ymd(first), end: ymd(last) };
  const snapped = floor === 'week' && !(WEEK_RE.test(start) && WEEK_RE.test(end))
    && (effective.start !== start || effective.end !== end);
  return { units, effective, snapped };
}

// --- column kinds ------------------------------------------------------------

const KINDS = ['sum', 'distinct', 'ratio', 'cohort', 'snapshot', 'none'];
// Output-only kind: a distinct column reported as its average per floor unit.
const OUTPUT_KINDS = [...KINDS, 'average'];

/** Output name of a column at a period: distinct columns become per-unit averages. */
export function outputName(column, kind, floor, period) {
  return kind === 'distinct' && period !== floor ? `${column}_avg_per_${floor}` : column;
}

function normalizeKind(spec, name, allowed = KINDS) {
  const k = typeof spec === 'string' ? { kind: spec } : { ...spec };
  if (!allowed.includes(k.kind)) throw new Error(`rollup: column "${name}" has unknown kind "${k.kind}"`);
  return k;
}

/**
 * Map spec metrics (core + overlay) to rollup column kinds, keyed by metric id —
 * for rows whose columns ARE metric ids (the adapter / connector path).
 */
export function columnKindsFromSpec(metrics) {
  const out = {};
  for (const m of metrics ?? []) {
    if (!m?.id || m.rollup === undefined) continue;
    out[m.id] = typeof m.rollup === 'string' ? m.rollup : { ...m.rollup };
  }
  return out;
}

const blank = (v) => v === null || v === undefined || v === '' || !Number.isFinite(Number(v));

// --- rollup --------------------------------------------------------------------

/**
 * Roll floor-grain rows up to a period.
 *
 * @param {Array<object>} rows        floor-grain rows (one per week / day / cohort)
 * @param {object} opts
 * @param {'week'|'day'} opts.floor   the atomic grain the rows are at
 * @param {string} opts.period        week | month | quarter | year | custom | day
 * @param {string} opts.keyField      the floor-key column (iso_week / cohort_week / date)
 * @param {object} opts.columns       { column: kind | {kind:'ratio'|'cohort', numerator, denominator, complement?} }
 * @param {{start:string,end:string}} [opts.range]  required for period=custom
 * @returns {{ rows: Array<object>, notes: string[], columns: object, columnMap: object }}
 *   `columns` = the output column kinds (feed them to comparePeriods); `columnMap`
 *   = input column → output column (distinct columns are renamed at a coarser period).
 */
export function rollup(rows, { floor, period, keyField, columns, range } = {}) {
  assertFloor(floor);
  assertPeriod(floor, period);
  if (typeof keyField !== 'string' || !keyField) throw new Error('rollup: keyField is required');
  const kinds = Object.fromEntries(Object.entries(columns ?? {}).map(([c, s]) => [c, normalizeKind(s, c)]));
  const list = Array.isArray(rows) ? rows : [];

  // Fail closed: every non-key column must be declared — nothing passes unlabelled.
  for (const r of list) {
    for (const c of Object.keys(r)) {
      if (c !== keyField && !(c in kinds)) throw new Error(`rollup: column "${c}" has no declared rollup kind`);
    }
  }
  for (const [c, k] of Object.entries(kinds)) {
    if (k.kind === 'ratio' || (k.kind === 'cohort' && (k.numerator || k.denominator))) {
      for (const part of [k.numerator, k.denominator]) {
        const pk = kinds[part]?.kind;
        if (pk !== 'sum' && pk !== 'distinct') {
          throw new Error(`rollup: ${k.kind} "${c}" needs summable columns; "${part}" is ${pk ?? 'undeclared'}`);
        }
      }
    }
  }

  // Index rows by floor key; duplicates are a data error, not something to sum.
  const byKey = new Map();
  for (const r of list) {
    const key = String(r[keyField] ?? '');
    anchorOf(key, floor);
    if (byKey.has(key)) throw new Error(`rollup: duplicate ${keyField} "${key}"`);
    byKey.set(key, r);
  }

  // Group into periods.
  const groups = new Map(); // periodKey -> expected units
  let custom = null;
  if (period === 'custom') {
    custom = customRangeUnits(range ?? {}, floor);
    groups.set('custom', custom.units);
  } else {
    for (const key of byKey.keys()) {
      const pk = periodKeyOf(key, floor, period);
      if (!groups.has(pk)) groups.set(pk, floorUnitsOf(pk, floor, period));
    }
  }

  const columnMap = Object.fromEntries(Object.entries(kinds).map(([c, k]) => [c, outputName(c, k.kind, floor, period)]));
  const outColumns = Object.fromEntries(Object.entries(kinds).map(([c, k]) =>
    [columnMap[c], columnMap[c] !== c ? 'average' : (typeof columns[c] === 'string' ? columns[c] : { ...k })]));

  const out = [];
  for (const [pk, expected] of [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const present = expected.filter((u) => byKey.has(u)).map((u) => byKey.get(u));
    const missing = expected.filter((u) => !byKey.has(u));
    const span = [unitSpan(expected[0], floor)[0], unitSpan(expected[expected.length - 1], floor)[1]];
    const row = {
      period: pk,
      period_start: ymd(span[0]),
      period_end: ymd(span[1]),
      floor_units: present.length,
      expected_units: expected.length,
      partial: missing.length > 0
    };
    if (missing.length) row.missing_units = missing;
    const incomplete = [];
    const summed = {};
    for (const [c, k] of Object.entries(kinds)) {
      if (k.kind !== 'sum' && k.kind !== 'distinct') continue;
      if (present.length === 0 || present.some((r) => blank(r[c]))) { summed[c] = null; incomplete.push(c); continue; }
      summed[c] = present.reduce((acc, r) => acc + Number(r[c]), 0);
    }
    for (const [c, k] of Object.entries(kinds)) {
      if (k.kind === 'sum') { row[c] = summed[c]; continue; }
      if (k.kind === 'distinct') {
        // Exact: the average of the per-unit distinct counts. Never a period total.
        row[columnMap[c]] = summed[c] === null ? null : (columnMap[c] === c ? summed[c] : summed[c] / present.length);
        continue;
      }
      if (k.kind === 'none') { row[c] = null; continue; }
      if (k.kind === 'snapshot') {
        const last = present[present.length - 1];
        row[c] = last && !blank(last[c]) ? Number(last[c]) : null;
        continue;
      }
      // ratio, or a cohort rate with named parts: pooled from summed parts
      if (k.kind === 'cohort' && !(k.numerator && k.denominator)) { row[c] = null; continue; }
      const num = summed[k.numerator], den = summed[k.denominator];
      if (num === null || den === null || den === 0) { row[c] = null; continue; }
      const v = num / den;
      row[c] = k.complement ? 1 - v : v;
    }
    if (incomplete.length) row.incomplete_columns = incomplete.map((c) => columnMap[c]);
    out.push(row);
  }

  return { rows: out, notes: rollupNotes(kinds, floor, period, custom), columns: outColumns, columnMap };
}

function rollupNotes(kinds, floor, period, custom) {
  const notes = [];
  const named = (kind) => Object.entries(kinds).filter(([, k]) => k.kind === kind).map(([c]) => c);
  if (period === floor) return notes;
  const distinct = named('distinct');
  if (distinct.length) {
    notes.push(`${distinct.map((c) => `${c}_avg_per_${floor}`).join(', ')}: average ${floor}ly distinct count over the ${period} — exact, and NOT the number of distinct people in the ${period} (that needs a native ${period} export or the connector). Step-to-step conversion from these averages is exact.`);
  }
  const cohort = named('cohort');
  if (cohort.length) {
    notes.push(`${cohort.join(', ')}: ${floor}ly cohorts grouped by ${period}, pooled; the retention / conversion window is unchanged (week-1 stays week-1).`);
  }
  const ratio = named('ratio');
  if (ratio.length) notes.push(`${ratio.join(', ')}: recomputed from the ${period}'s summed numerator ÷ denominator (not an average of ${floor}ly rates).`);
  const snap = named('snapshot');
  if (snap.length) notes.push(`${snap.join(', ')}: point-in-time — the last ${floor} of each ${period}.`);
  const none = named('none');
  if (none.length) notes.push(`${none.join(', ')}: cannot be rolled up (median / top-share) — null; ask the source for the ${period} value.`);
  if (floor === 'week' && period !== 'custom') {
    notes.push(`Periods are ISO-week-composed: a week belongs to the ${period} its Thursday falls in, so period_start / period_end can sit a few days off the calendar ${period}.`);
  }
  if (custom?.snapped) notes.push(`Custom range snapped to whole weeks: ${custom.effective.start} .. ${custom.effective.end}.`);
  return notes;
}

/**
 * Roll up, THEN apply the k-anon floor to the period rows — the period's own
 * denominator decides, never the floor rows' suppression. `sub_k_units` counts
 * floor units below k inside each period: when a period passes but contains one,
 * the period total must not travel next to the floor rows (subtraction would
 * recover the suppressed unit).
 */
export function rollupAndGuard(rows, rollupOpts, guardCfg = {}) {
  const { baseField, k = 5, protect, enabled = true } = guardCfg;
  if (typeof baseField !== 'string' || !baseField) throw new Error('rollupAndGuard: guardCfg.baseField is required');
  const { rows: periodRows, notes, columns: outColumns, columnMap } = rollup(rows, rollupOpts);
  const floorRows = Array.isArray(rows) ? rows : [];
  const keyField = rollupOpts.keyField;
  const subK = new Map();
  for (const pr of periodRows) subK.set(pr.period, 0);
  for (const r of floorRows) {
    const base = Number(r[baseField]);
    if (Number.isFinite(base) && base >= k) continue;
    const key = String(r[keyField]);
    const pk = rollupOpts.period === 'custom'
      ? (customRangeUnits(rollupOpts.range, rollupOpts.floor).units.includes(key) ? 'custom' : null)
      : periodKeyOf(key, rollupOpts.floor, rollupOpts.period);
    if (pk !== null && subK.has(pk)) subK.set(pk, subK.get(pk) + 1);
  }
  // The base is judged on the PERIOD row. For a distinct base that is the
  // per-unit average: an average ≥ k means some unit held ≥ k distinct people,
  // so the period did too — whereas a person-unit SUM ≥ k could be one person
  // counted k times.
  const valueCols = Object.values(columnMap);
  const guarded = applyMinCohort(
    periodRows.map((r) => ({ ...r, sub_k_units: subK.get(r.period) ?? 0 })),
    { k, baseField: columnMap[baseField] ?? baseField, protect: protect ? protect.map((c) => columnMap[c] ?? c) : valueCols, enabled }
  );
  const outNotes = [...notes];
  if (guarded.rows.some((r) => r.sub_k_units > 0 && !r._cohort_suppressed)) {
    outNotes.push(`Some periods contain ${rollupOpts.floor}s below k=${k}: share these period rows instead of, not alongside, the ${rollupOpts.floor}ly rows.`);
  }
  return { rows: guarded.rows, suppressed: guarded.suppressed, notes: outNotes, columns: outColumns, columnMap };
}

// --- period-over-period ---------------------------------------------------------

/** The key one period earlier ('prev') or one year earlier ('yoy'); null when none exists. */
export function comparisonKey(key, period, mode) {
  if (mode !== 'prev' && mode !== 'yoy') throw new Error("comparisonKey: mode must be 'prev' or 'yoy'");
  let m;
  if (period === 'year') return /^\d{4}$/.test(key) ? String(+key - 1) : null;
  if (period === 'quarter' && (m = /^(\d{4})-Q([1-4])$/.exec(key))) {
    if (mode === 'yoy') return `${+m[1] - 1}-Q${m[2]}`;
    return +m[2] === 1 ? `${+m[1] - 1}-Q4` : `${m[1]}-Q${+m[2] - 1}`;
  }
  if (period === 'month' && (m = /^(\d{4})-(\d{2})$/.exec(key))) {
    if (mode === 'yoy') return `${+m[1] - 1}-${m[2]}`;
    return +m[2] === 1 ? `${+m[1] - 1}-12` : `${m[1]}-${pad(+m[2] - 1)}`;
  }
  if (period === 'week' && (m = WEEK_RE.exec(key))) {
    if (mode === 'prev') { const t = weekThursday(key); return t ? isoWeekOf(addDays(t, -7)) : null; }
    const prior = `${+m[1] - 1}-W${m[2]}`;
    return weekThursday(prior) ? prior : null;
  }
  if (period === 'day') {
    const d = parseDay(key);
    if (!d) return null;
    if (mode === 'prev') return ymd(addDays(d, -1));
    const prior = `${d.getUTCFullYear() - 1}${key.slice(4)}`;
    return parseDay(prior) ? prior : null;
  }
  throw new Error(`comparisonKey: no ${mode} comparison for ${period} "${key}"`);
}

/**
 * Period-over-period deltas (MoM / QoQ / YoY / WoW) from rolled-up period rows —
 * the one shared definition every playbook leans on (HR4).
 *
 * Pass the `columns` that rollup() returned (output names and kinds). For sum
 * columns, when the two periods hold a different number of floor units (a
 * 5-week vs a 4-week month), `per_unit_rel_change` compares the per-unit
 * averages and the delta is flagged `unequal_length`. Averages (rolled distinct
 * columns) are already per unit. Ratios compare the recomputed rates:
 * `abs_change` is in rate units (×100 = points).
 */
export function comparePeriods(periodRows, { period, columns, mode }) {
  const kinds = Object.fromEntries(Object.entries(columns ?? {}).map(([c, s]) => [c, normalizeKind(s, c, OUTPUT_KINDS)]));
  const byKey = new Map((periodRows ?? []).map((r) => [r.period, r]));
  const out = [];
  for (const cur of periodRows ?? []) {
    const prevKey = comparisonKey(cur.period, period, mode);
    const prev = prevKey ? byKey.get(prevKey) : undefined;
    if (!prev) continue;
    for (const [c, k] of Object.entries(kinds)) {
      if (k.kind === 'none') continue;
      const a = cur[c], b = prev[c];
      const flags = [];
      if (cur.partial || prev.partial) flags.push('partial');
      if (cur._cohort_suppressed || prev._cohort_suppressed) flags.push('suppressed');
      const unequal = cur.floor_units !== prev.floor_units;
      const lengthBound = k.kind === 'sum';
      if (unequal && lengthBound) flags.push('unequal_length');
      const d = {
        period: cur.period, compare_to: prev.period, mode, column: c, kind: k.kind,
        current: a ?? null, previous: b ?? null, abs_change: null, rel_change: null, flags
      };
      if (a !== null && a !== undefined && b !== null && b !== undefined) {
        d.abs_change = a - b;
        d.rel_change = b === 0 ? null : (a - b) / b;
        if (unequal && lengthBound && cur.floor_units > 0 && prev.floor_units > 0) {
          const pa = a / cur.floor_units, pb = b / prev.floor_units;
          d.per_unit_rel_change = pb === 0 ? null : (pa - pb) / pb;
        }
      }
      out.push(d);
    }
  }
  return out;
}
