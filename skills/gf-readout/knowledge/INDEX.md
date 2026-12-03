# Knowledge base index — v0.2.0

Validated by `tools/validate-cards.mjs` (`node tools/validate-cards.mjs` must
report `cards: OK (30 validated)` with zero errors). Client instances record
this version at install time (hard rule 5) — a client's copilot always knows
which knowledge base version it was provisioned against.

## Principles (10)

| id | grade | title |
|---|---|---|
| anchoring | A | Anchoring |
| choice-overload | C | Choice overload |
| commitment-consistency | B | Commitment & consistency |
| defaults-status-quo | A | Defaults & status-quo bias |
| friction-cost | A | Friction cost |
| goal-gradient | B | Goal-gradient effect |
| loss-aversion | B | Loss aversion |
| peak-end-rule | B | Peak-end rule |
| scarcity-urgency | C | Scarcity & urgency |
| social-proof | B | Social proof |

## Methods (7)

| id | grade | title |
|---|---|---|
| mde-sample-size | A | Minimum detectable effect & sample size |
| no-peeking | A | No peeking — stopping rules and repeated significance testing |
| post-hoc-segments | A | Post-hoc segmentation and the multiple-comparisons trap |
| prioritization-ice-pxl | C | Prioritization scoring — ICE and PXL |
| sample-ratio-mismatch | A | Sample-ratio mismatch — check the split before reading the lift |
| test-full-weeks | B | Run tests in whole weeks |
| when-not-to-test | B | When not to test — reversible bets under low traffic |

## Benchmarks (5)

| id | grade | title |
|---|---|---|
| free-to-paid | B | Free-to-paid conversion — freemium vs. trial, PLG SaaS |
| onboarding-completion | C | Multi-step onboarding completion — PLG SaaS |
| signup-to-activation | B | Signup-to-activation within first week — PLG SaaS |
| visitor-to-signup | B | Marketing-site visitor-to-signup — PLG SaaS |
| w1-retention-saas | C | Week-1 retention curve — PLG SaaS cohorts |

## Judgment (8)

| id | grade | title |
|---|---|---|
| verify-instrumentation-first | B | Verify instrumentation before trusting a metric |
| diagnose-cliff-walk-the-flow | C | A silent drop-off is a context-break tell, not a friction diagnosis |
| experiment-requires-measurable-hypothesis | B | Every experiment needs a measurable hypothesis — including discovery tests |
| tactics-need-enabling-conditions | C | A failed tactic is usually missing scaffolding, not broken |
| match-measurement-horizon-to-mechanism | C | Match the measurement horizon to the mechanism, not the reporting cycle |
| novelty-and-primacy-effects | B | Novelty and primacy effects — an early read can fade or recover |
| quant-to-qual-escalation | C | Escalate from quantitative to qualitative when breakdowns stop producing hypotheses |
| copilot-confidence-boundary | C | Two-tier confidence boundary — label soft overreach, refuse hard stops |
