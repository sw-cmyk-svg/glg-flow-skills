// adapters/_shared/min-cohort-guard.mjs
//
// The k-anonymity floor the connector map requires beyond "no raw endpoint"
// (2026-11-19 boundary decision, point 4). Shared by every GF analytics adapter
// (PostHog, Amplitude, …) because the floor is source-agnostic: it operates on
// aggregate OUTPUT rows, whatever tool produced them.
//
// "No raw endpoint" is necessary but not sufficient — a low-cardinality
// aggregate cut can re-identify (a cohort of one). So the adapter enforces a
// minimum-cohort-size guard on output rows before any row reaches the model: a
// weekly/cohort row whose denominator is below k has its derived counts/rates
// suppressed (nulled) rather than passed.
//
// Enforced at the adapter, default-on + waivable (the same stance as HR2). This
// is the analytics-path analogue of the SQL views' aggregates-only invariant:
// the views/queries stop user-level ROWS from leaving; this stops a cohort small
// enough to BE a user from leaving as an aggregate.
//
// Pure function, no I/O. The guard's config (k, baseField, protect, enabled)
// lives in each per-client connector-config-template.yaml.

const DEFAULT_K = 5; // FOUNDER-RATIFY: statistical-disclosure cell-suppression floor.

/**
 * Suppress aggregate rows whose cohort/denominator is below k.
 *
 * Fail-closed: a row whose base field is missing or not a finite number is
 * treated as unsafe and suppressed (we never pass a count we cannot size).
 *
 * @param {Array<object>} rows - adapter output rows (one per iso-week / cohort-week)
 * @param {object} cfg
 * @param {number}  [cfg.k=DEFAULT_K]    - minimum cohort size to pass unredacted
 * @param {string}  cfg.baseField        - the denominator column (e.g. "cohort_size", "visit_users")
 * @param {string[]} cfg.protect         - the columns suppressed when base < k
 * @param {boolean} [cfg.enabled=true]   - when false, rows pass through untouched (waiver path)
 * @returns {{ rows: Array<object>, suppressed: number }}
 */
export function applyMinCohort(rows, cfg = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const { k = DEFAULT_K, baseField, protect = [], enabled = true } = cfg;

  if (enabled === false) {
    return { rows: list.map((r) => ({ ...r })), suppressed: 0 };
  }
  if (typeof baseField !== 'string' || baseField.length === 0) {
    throw new Error('applyMinCohort: cfg.baseField is required');
  }

  let suppressed = 0;
  const out = list.map((row) => {
    const base = Number(row?.[baseField]);
    const unsafe = !Number.isFinite(base) || base < k;
    if (!unsafe) return { ...row };
    suppressed++;
    const masked = { ...row, _cohort_suppressed: true };
    for (const field of protect) {
      if (field in masked) masked[field] = null;
    }
    return masked;
  });

  return { rows: out, suppressed };
}

/** True if a row was redacted by applyMinCohort. */
export function isSuppressed(row) {
  return row?._cohort_suppressed === true;
}

export { DEFAULT_K as MIN_COHORT_DEFAULT_K };
