---
id: sample-ratio-mismatch
collection: methods
title: Sample-ratio mismatch — check the split before reading the lift
grade: A
sources:
  - ref: "Fabijan, Gupchup, Gupta, Omhover, Qin, Vermeer & Dmitriev (2019), 'Diagnosing Sample Ratio Mismatch in Online Controlled Experiments: A Taxonomy and Rules of Thumb for Practitioners', KDD"
    year: 2019
  - ref: "Kohavi, Tang & Xu (2020), 'Trustworthy Online Controlled Experiments', Cambridge University Press — guardrail metrics and the sample-ratio check"
    year: 2020
status: active
---

## Claim
When the users actually assigned to each arm differ from the planned split
by more than chance allows (a chi-square test of the arm counts against the
planned ratio, flagged at a very low p-value such as p < 0.001), the arms are
no longer comparable. Something removed or added users unevenly — a redirect,
a bot filter, a logging gap, a trigger that fires in one arm only — and the
lift is confounded by whatever did it. A mismatched test has no valid read,
however strong its result looks.

## Applicability — works when
- Any randomized A/B or A/B/n test with a known planned split, read from
  per-arm exposure counts or from the experiment tool's own SRM flag
- Checked first, before anyone looks at the primary metric, so a good-looking
  lift can't argue its way past a broken split
- The threshold is strict (p < 0.001) because the check runs on every test
  and a looser bar would discard valid tests by chance

## Backfires when
- The planned split itself was changed mid-test (a ramp from 10% to 50%) and
  the check compares against the wrong ratio — compare per stage, or against
  the ratio actually configured
- Very large tests flag tiny, harmless imbalances; the flag is the trigger to
  find the cause, not proof the effect is fake
- Teams "fix" an SRM by trimming users until the counts match, which
  reintroduces the selection bias the check exists to catch

## Growth applications
- Before reading a signup_rate or activation_rate test, confirm the arm
  counts match the planned split; a fail means rerun, not "directionally
  positive"
- Treat an SRM on a paying_conversion test caused by a checkout redirect in
  one arm as an instrumentation bug to fix (see verify-instrumentation-first)
- Add the SRM check to every read-out's validity step, ahead of lift,
  interval and guardrails

## Practice stance
We check the split before we look at the result, every time, and an SRM
fail ends the read: the verdict is "no valid read" and the decision is a
rerun once the cause is found. We don't salvage a mismatched test by
trimming or reweighting it after the fact.
