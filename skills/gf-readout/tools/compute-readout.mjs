#!/usr/bin/env node
// tools/compute-readout.mjs — P13: turn per-arm A/B counts into a read-out result block.
//
//   node tools/compute-readout.mjs --plan plan.json --in counts.csv \
//        --split 50:50 --start 2026-11-02 --end 2026-11-29
//
// Code does the statistics; the read-out playbook does the judgment. This is the
// deterministic half, for clients whose experiment tool gives them counts but no
// stats. Given validate's plan (primary + guardrail metric ids, horizon) and each
// arm's exposed users and converting users per metric, it prints:
//   - run: days, weeks, whole weeks, whether the pre-registered horizon was reached
//   - srm: a chi-square test of the observed split against the planned split,
//     flagged `fail` at p < 0.001 (the industry convention)
//   - primary + guardrails: control and variant rates, absolute and relative lift,
//     a two-proportion 95% interval (normal approximation, unpooled), a two-sided
//     p-value (pooled z test) and `significant` (the interval excludes zero)
// The input is `arm,users,<metric_id>…` with exactly two rows, `control` and one
// variant. Identifier-like columns and metrics the plan does not name refuse the
// whole file (fail-closed, HARD-RULE 2). Below MIN_EVENTS conversions or
// non-conversions in an arm the normal approximation is unsafe, so it refuses and
// asks for the experiment tool's own stats instead of being quietly wrong.

import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv, guardAggregateHeader, countOf } from './aggregate-export.mjs';

export const MIN_EVENTS = 10;
export const SRM_ALPHA = 0.001;
const Z95 = 1.959963984540054;

// --- statistics ---------------------------------------------------------------

/** Complementary error function (Numerical Recipes erfcc; |error| < 1.2e-7). */
function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418
    + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587
    + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

/** Two-sided p-value of a standard-normal statistic. */
export function twoSidedP(z) {
  return Math.min(1, erfc(Math.abs(z) / Math.SQRT2));
}

/** Two-proportion comparison: lift, 95% interval (unpooled), p-value (pooled z). */
export function compareProportions({ nC, xC, nV, xV }) {
  const pC = xC / nC;
  const pV = xV / nV;
  const lift = pV - pC;
  const se = Math.sqrt((pC * (1 - pC)) / nC + (pV * (1 - pV)) / nV);
  const pooled = (xC + xV) / (nC + nV);
  const se0 = Math.sqrt(pooled * (1 - pooled) * (1 / nC + 1 / nV));
  const z = se0 === 0 ? 0 : lift / se0;
  const ci = [lift - Z95 * se, lift + Z95 * se];
  return {
    control: pC,
    variant: pV,
    abs_lift: lift,
    rel_lift: pC === 0 ? null : lift / pC,
    ci95: ci,
    p_value: twoSidedP(z),
    significant: ci[0] > 0 || ci[1] < 0
  };
}

/** Chi-square goodness of fit of two arms' sizes against a planned split (df = 1). */
export function srmCheck(nC, nV, shareC) {
  const total = nC + nV;
  const eC = total * shareC;
  const eV = total * (1 - shareC);
  const chi = ((nC - eC) ** 2) / eC + ((nV - eV) ** 2) / eV;
  const p = twoSidedP(Math.sqrt(chi)); // df = 1: P(chi2 > c) = P(|Z| > sqrt(c))
  return { chi_square: chi, p_value: p, result: p < SRM_ALPHA ? 'fail' : 'pass' };
}

// --- input --------------------------------------------------------------------

/** The plan object, from validate's full output or the bare validation_plan. */
export function planOf(json) {
  const plan = json?.validation_plan ?? json;
  if (!plan || typeof plan !== 'object') throw new Error('plan: not an object');
  if (typeof plan.primary_metric !== 'string' || !plan.primary_metric) throw new Error('plan: primary_metric is required');
  const guardrails = Array.isArray(plan.guardrail_metrics) ? plan.guardrail_metrics.filter((g) => typeof g === 'string' && g) : [];
  const horizon = Number(plan.horizon_weeks);
  return {
    primary: plan.primary_metric,
    guardrails: guardrails.filter((g) => g !== plan.primary_metric),
    horizonWeeks: Number.isFinite(horizon) && horizon > 0 ? horizon : null
  };
}

export function parseSplit(text) {
  const parts = String(text ?? '50:50').split(/[:/]/).map(Number);
  if (parts.length !== 2 || parts.some((p) => !Number.isFinite(p) || p <= 0)) {
    throw new Error(`--split "${text}": expected control:variant, e.g. 50:50`);
  }
  return parts[0] / (parts[0] + parts[1]);
}

function dayOf(text, flag) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(text ?? ''))) throw new Error(`${flag} must be YYYY-MM-DD`);
  const t = Date.parse(`${text}T00:00:00Z`);
  if (!Number.isFinite(t)) throw new Error(`${flag} "${text}" is not a date`);
  return t;
}

/** Inclusive run length and whether it reached the pre-registered horizon. */
export function runOf(start, end, horizonWeeks) {
  const days = Math.round((dayOf(end, '--end') - dayOf(start, '--start')) / 86400000) + 1;
  if (days < 1) throw new Error('--end is before --start');
  const weeks = days / 7;
  return {
    start, end, days,
    weeks: round(weeks, 2),
    whole_weeks: days % 7 === 0,
    horizon_weeks: horizonWeeks,
    ran_full_horizon: horizonWeeks == null ? null : weeks >= horizonWeeks
  };
}

// --- the read-out block -------------------------------------------------------

/** Pure: plan + export text + split/dates → { ok, result } or { ok: false, refusal }. */
export function computeReadout({ plan: planJson, csv, split = '50:50', start, end }) {
  const plan = planOf(planJson);
  const { header, rows } = parseCsv(csv);
  guardAggregateHeader(header, [{ required: ['arm', 'users', plan.primary], optional: plan.guardrails }]);

  if (rows.length !== 2) throw new Error(`expected exactly two arms (control + one variant), got ${rows.length} rows — for a multi-arm test use the experiment tool's own stats`);
  const control = rows.find((r) => r.arm.toLowerCase() === 'control');
  const variant = rows.find((r) => r !== control);
  if (!control) throw new Error('one arm must be named "control"');

  const nC = countOf(control.users, 'control users');
  const nV = countOf(variant.users, `${variant.arm} users`);
  if (!nC || !nV) throw new Error('each arm needs a positive users count');

  const metrics = [plan.primary, ...plan.guardrails.filter((g) => header.includes(g))];
  const tooSmall = [];
  const compared = {};
  for (const m of metrics) {
    const xC = countOf(control[m], `control ${m}`);
    const xV = countOf(variant[m], `${variant.arm} ${m}`);
    if (xC == null || xV == null) throw new Error(`metric "${m}" has a blank count`);
    if (xC > nC || xV > nV) throw new Error(`metric "${m}": converting users exceed the arm's users`);
    for (const [arm, x, n] of [['control', xC, nC], [variant.arm, xV, nV]]) {
      if (Math.min(x, n - x) < MIN_EVENTS) tooSmall.push(`${m} (${arm}: ${x} of ${n})`);
    }
    compared[m] = compareProportions({ nC, xC, nV, xV });
  }
  if (tooSmall.length) {
    return {
      ok: false,
      refusal: [`fewer than ${MIN_EVENTS} conversions or non-conversions in ${tooSmall.join('; ')} — the normal approximation is unsafe here; use the experiment tool's own stats`]
    };
  }

  const shareC = parseSplit(split);
  const result = {
    stats_source: 'compute-readout',
    primary_metric: plan.primary,
    arms: [{ arm: 'control', users: nC }, { arm: variant.arm, users: nV }],
    planned_split: { control: round(shareC, 4), [variant.arm]: round(1 - shareC, 4) },
    run: start && end ? runOf(start, end, plan.horizonWeeks) : null,
    srm: shape(srmCheck(nC, nV, shareC)),
    primary: { metric: plan.primary, ...shape(compared[plan.primary]) },
    guardrails: plan.guardrails.filter((g) => compared[g]).map((g) => ({ metric: g, ...shape(compared[g]) }))
  };
  const notMeasured = plan.guardrails.filter((g) => !compared[g]);
  const notes = [
    `SRM ${result.srm.result} (p = ${result.srm.p_value}); primary ${plan.primary} lift ${result.primary.abs_lift} (95% interval ${result.primary.ci95.join(' to ')}).`,
    'Rates and lifts are fractions (0.012 = 1.2 percentage points); the interval is on the absolute lift.'
  ];
  if (!result.run) notes.push('No --start/--end given: run length and horizon are not checked.');
  if (notMeasured.length) {
    result.guardrails_not_supplied = notMeasured;
    notes.push(`Guardrail(s) in the plan but not in the export: ${notMeasured.join(', ')}.`);
  }
  return { ok: true, result, notes };
}

function shape(r) {
  const out = {};
  for (const [k, v] of Object.entries(r)) {
    if (k === 'p_value') out[k] = Number(v.toPrecision(3));
    else if (typeof v === 'number') out[k] = round(v, k === 'chi_square' ? 3 : 5);
    else if (Array.isArray(v)) out[k] = v.map((x) => round(x, 5));
    else out[k] = v;
  }
  return out;
}

function round(x, dp) { const f = 10 ** dp; return Math.round(x * f) / f; }

// --- CLI ----------------------------------------------------------------------

function parseArgs(argv) {
  const a = {};
  const flags = { '--plan': 'plan', '--in': 'in', '--split': 'split', '--start': 'start', '--end': 'end' };
  for (let i = 0; i < argv.length; i++) {
    const key = flags[argv[i]];
    if (!key) throw new Error(`unknown flag ${argv[i]}`);
    const v = argv[++i];
    if (v === undefined) throw new Error(`${argv[i - 1]} needs a value`);
    a[key] = v;
  }
  for (const req of ['plan', 'in']) if (!a[req]) throw new Error(`--${req} is required`);
  if (!!a.start !== !!a.end) throw new Error('--start and --end go together');
  return a;
}

export function runComputeReadoutCli(argv, { readFile = (p) => readFileSync(p, 'utf8') } = {}) {
  try {
    const a = parseArgs(argv);
    const r = computeReadout({ plan: JSON.parse(readFile(a.plan)), csv: readFile(a.in), split: a.split, start: a.start, end: a.end });
    if (!r.ok) {
      return {
        stdout: JSON.stringify({ refused: true, reasons: r.refusal }, null, 2) + '\n',
        stderr: `compute-readout: refused — ${r.refusal.join('; ')}\n`,
        code: 2
      };
    }
    return { stdout: JSON.stringify(r.result, null, 2) + '\n', stderr: r.notes.map((n) => `- ${n}`).join('\n') + '\n', code: 0 };
  } catch (e) {
    return { stdout: '', stderr: `compute-readout: ${e.message}\n`, code: 1 };
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(path.resolve(process.argv[1]))) {
  const { stdout, stderr, code } = runComputeReadoutCli(process.argv.slice(2));
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exit(code);
}
