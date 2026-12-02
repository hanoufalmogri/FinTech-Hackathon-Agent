# Validation plan

The tool's ratings are **unproven**. This plan must be completed, and its result signed off by the
organisers, before the tool's ratings or ranking are used for real decisions.

## Timeline

- Registration: 13–26 December 2026. Screening: 27 December 2026 – 7 January 2027.
- There are no earlier applications to test on. The form is published only once every question is
  final, so the validation sample comes from the **first real registrations after 13 December**.

## Steps

1. **Sample.** As registrations arrive, take 20–30 complete teams. Include all three tracks, both
   answer languages, and strong, middling and weak applications.
2. **Split before looking.** Randomly assign about two thirds to a calibration set and one third to
   a held-out set. Write the split down. Never tune prompts, anchors or weights on the held-out set.
3. **Independent human ratings.** Two organisers each rate every sampled team on the approved
   rubric, using `npm run calibrate` packets, without seeing the tool's ratings or each other's.
   Record "not enough evidence" as blank, never as zero.
4. **Human agreement.** Run `npm run compare`. If the two organisers disagree a lot, fix the anchors
   before judging the tool: the tool cannot be more consistent than the rubric.
5. **Calibration set.** Run the tool (approved rubric, local model) on the calibration set, compare
   with the organisers, and adjust anchor wording if needed. Record every change.
6. **Held-out test.** Run the tool once on the held-out set with everything frozen. Compare with the
   organisers using `npm run benchmark -- --split holdout` and `npm run compare`.
7. **Shortlist checks.** Run `npm run benchmark-shortlist` to report overlap with the organisers'
   own shortlist of the sample, how many teams near the cut change side when weights vary within the
   agreed ranges, and how many change side between two repeated runs.
8. **Sign-off.** The organisers compare the held-out results with the pass threshold below and
   record their decision.

## Pass threshold (organisers set this)

- Minimum agreement between the tool and each organiser on the held-out set, per criterion:
  **`[TO BE SET BY ORGANISERS]`** (for example a quadratic-weighted kappa or mean absolute error).
- Maximum share of teams near the cut that may change side between repeated runs:
  **`[TO BE SET BY ORGANISERS]`**.
- Signed off by: **`[NAME, ROLE, DATE]`**.

If the threshold is not met, the tool is used only to collect evidence (no ratings) and people rank
the teams.

## Limits of this plan

- 20–30 teams is a small sample. Agreement figures will have wide uncertainty; the tools report
  intervals where the sample allows.
- Agreement with two organisers is not proof that the tool is fair or right; organisers can share
  the same blind spots.
- Repeat the held-out check after any change to the model, prompt, rubric or masking rules.
