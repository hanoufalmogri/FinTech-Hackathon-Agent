# Statistical roadmap and design notes

Background for the evaluation design. Items marked **implemented** exist in the code; everything
else is a plan, not a claim.

## Evaluation unit: the team

Assess what the members bring to the proposed work together. Do not average or add up individual
credentials, and do not reward size. Design, research and analysis count alongside code. This stage
screens applications for the online phase; it does not judge finished prototypes, and the
in-person-phase agent must not reuse its scores.

## Human calibration

- **Implemented:** blind packets and worksheets (`calibrate`), reviewer and tool comparisons
  (`compare`), held-out benchmark (`benchmark`).
- Pilot on the first 20–30 real registrations after 13 December 2026, covering tracks, languages and
  evidence levels ([VALIDATION_PLAN.md](VALIDATION_PLAN.md)).
- Two organisers rate independently before seeing tool ratings or each other's. Keep original
  ratings as well as any agreed reference. Report held-out agreement only.

## Diagnostics

- **Reviewer agreement (implemented):** per-criterion agreement and quadratic-weighted kappa with
  sample size and a seeded paired bootstrap interval. Intervals are withheld below five teams and
  when more than 5% of kappa replicates are undefined.
- **Tool–reviewer agreement (implemented):** signed difference, mean absolute error and exact
  agreement per criterion. Correlation alone is not enough.
- **Repeatability (implemented as inputs):** per-team spread of repeated ratings; repeat-run side
  changes at the cut in `benchmark-shortlist`. Repeated runs are not new teams.
- **Weight sensitivity (implemented):** totals under documented weight scenarios, and side changes
  at the cut when weights vary within agreed ranges.
- **Shortlist overlap (implemented):** tool top N against the organisers' own list.
- **Missing evidence (planned):** describe how often each criterion is "not enough evidence", by
  track and language. Evidence coverage is not ability.
- **Counterfactual checks:** fictional name substitutions give identical masked payloads
  (implemented as a test). Arabic/English or style variants need a person to confirm the meaning is
  unchanged before comparing ratings (supported by `equivalenceReviewed` in the benchmark).
- **Optional-source dependence (planned):** remove CV or GitHub evidence and measure the change.

## Interpretation rules

- Resample teams, not individual ratings; keep a team's repeated runs and variants together.
- A repeated-run range describes model variability, not the chance a team will succeed.
- Earlier acceptance decisions are not ground truth. Predictive validity would need defined future
  outcomes and its own study.
- Recheck after any change to the model, prompt, rubric or masking rules.

## Rubric

Approved rubric `v2-2026-12` in `config/rubric.json`: challenge relevance (30), feasibility of the
idea (20), data and AI approach (20), demonstrated execution (15) and team coverage (15). Since
questions version 4 the form no longer asks for a prototype plan, so feasibility is judged from
`team_idea`, plus `prototype_plan` when an older row has it. Each has five behavioural anchors
(0–4). Prior collaboration is context, not a requirement. Education prestige, writing polish, team
size and optional attachments are not criteria. Publish the criteria to applicants before use.
