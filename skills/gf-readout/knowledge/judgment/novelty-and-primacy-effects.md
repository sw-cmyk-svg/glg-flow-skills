---
id: novelty-and-primacy-effects
collection: judgment
title: Novelty and primacy effects — an early read can fade or recover
grade: B
sources:
  - ref: "Kohavi, Tang & Xu (2020), 'Trustworthy Online Controlled Experiments', Cambridge University Press — novelty and primacy effects, and long-running effects"
    year: 2020
  - ref: "Hohnhold, O'Brien & Tang (2015), 'Focusing on the Long-term: It's Good for Users and Business', KDD"
    year: 2015
status: active
---

## Claim
If existing users react to a change because it is new, an early lift can fade
as the novelty wears off (a novelty effect); if they resist it because it
breaks a habit, an early dip can recover as they adapt (a primacy effect).
Either way the first weeks misstate the lasting effect. When a test's horizon
is shorter than the adaptation the change needs, the honest read says the
result may not hold, and a lift that shrinks week over week is a warning, not
a win.

## Applicability — works when
- The change alters something returning users already know — navigation,
  layout, a default, a notification cadence — rather than a first-run flow
  that new users meet only once
- The result can be split by exposure week or by new vs returning users, so a
  trend in the treatment effect is visible
- The decision depends on the lasting effect (a permanent ship), not on a
  short campaign

## Backfires when
- "It might be novelty" is used to dismiss every positive result; the claim
  needs a fading trend or a new-vs-returning gap, not a shrug
- New users dominate the sample — they have no habit to break, so novelty
  and primacy barely apply and a longer test only costs time
- The horizon is stretched indefinitely waiting for a fade that never shows

## Growth applications
- For a redesigned activation checklist shown to returning users, compare
  the activation_rate effect in week 1 with week 4 before calling it
- Read a notification-cadence change on w1_retention and w4_retention, not
  on the first week's open rate alone
- When a test ran short of the mechanism, report the result as provisional
  and name the follow-up read (see match-measurement-horizon-to-mechanism)

## Practice stance
We set the horizon to cover adaptation before launch, and at read-out we
look at whether the effect is stable across weeks before we call it. A lift
that is still shrinking at the end of the test is reported as such, with a
follow-up read scheduled, not rounded up to a win.
