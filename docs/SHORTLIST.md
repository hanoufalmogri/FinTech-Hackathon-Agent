# Shortlist

`npm run shortlist -- --input data/run-ID` proposes about 200 teams for the online phase. The
organisers make the final list.

## When it runs

- Only when the run's rubric has `approved: true`. The shipped rubric `v2-2026-12` is approved; an
  unapproved rubric is refused.
- Only when the band sizes in `config/shortlist.json` are set. The shipped file leaves them `null`
  for the organisers to set.

## What is ranked

Only teams with a total score. A total exists only when every criterion was rated. These are **never
ranked and never silently cut**; they go to `needs-human-review.csv` with a reason:

- teams flagged at import (incomplete, missing required answer, conflicting rows, invalid counts);
- teams whose evaluation failed or produced no report;
- teams with any criterion rated "not enough evidence";
- teams in an unresolved tie inside the borderline band (these are also ranked).

## Score

`team_score = Σ weight_i × rating_i / 4`, with weights summing to 100, rounded to two decimals.
Ratings are 0–4 from the approved anchors.

## Tie rule

1. Higher total score ranks higher.
2. If equal, compare weighted points on each criterion listed in `tieBreakOrder`, in that order. The
   agreed order is relevance (`problem`), `feasibility`, `data_ai`, `execution`, `coverage`.
3. If still equal, the teams **share the same rank** and are flagged `unresolved_tie` for people to
   decide.

The rule never uses names, aliases, team codes, registration order or the language of the answers.
Rows inside an unresolved tie are listed by an input hash only so the file is stable; that order
carries no meaning.

## Bands

Set in `config/shortlist.json`:

- `clearlyIn` — ranks 1 to `clearlyIn`.
- `borderline` — the next `borderline` ranks. It must contain the target place (`target`, 200).
- Everything below is `clearly_out`.

Example only: `clearlyIn: 170, borderline: 60` puts ranks 171–230 in the borderline band.

## Quotas (optional)

Default: none. To set minimums or maximums per track or challenge:

```json
"quotas": {
  "tracks": { "1": { "min": 50, "max": 90 } },
  "challenges": { "3.2": { "min": 10, "max": null } }
}
```

The proposal fills places in rank order, skipping a team whose group has reached its maximum. It
then meets each minimum by swapping in the best-ranked missing team of that group for the
lowest-ranked proposed team whose groups can spare one. Every adjustment is written in the
`quota_note` column. A minimum that cannot be met (for example too few scored teams in that group)
is listed under `unmetQuotas` in `summary.json`; people decide what to do.

## Spread report

`summary.json` always reports how proposed teams, and all scored teams, spread across tracks,
challenges and answer language (`ar`, `en`, `mixed`), whatever the quota settings.

## Output

A new folder `shortlist-<timestamp>` inside the run, so earlier decision files are never
overwritten:

- `decisions.csv` — rank, team alias, score, band, proposed by tool, tie flag, quota note, track,
  challenge, language, points per criterion, and empty `organiser_decision` and `organiser_reason`.
- `needs-human-review.csv` — team, reason, and the same two empty columns.
- `decision-records.json` — per team: rank, band, score per criterion, quotes relied on, run,
  rubric, prompt, mask, catalog and model versions, and a plain-language summary.
- `summary.json` — configuration used and the spread report.

## Validating the shortlist

`npm run benchmark-shortlist -- --input validation.json` reports, from saved scored reports only:

- **overlap** between the tool's top N and the organisers' own shortlist;
- **weight sensitivity**: teams that change side of the cut when weights are sampled within the
  documented `weightRanges`;
- **repeat runs**: teams that change side between repeated runs of the same input.

```json
{
  "runs": ["data/run-A", "data/run-B"],
  "target": 200,
  "tieBreakOrder": ["problem", "feasibility", "data_ai", "execution", "coverage"],
  "organiserShortlist": ["TEAM-001", "TEAM-007"],
  "weightRanges": { "execution": { "min": 15, "max": 30 } },
  "samples": 500,
  "seed": 42
}
```

`weightRanges` must list every criterion.

## The in-person phase

A second, separate agent will later choose 30–50 of the online-phase teams. It may reuse `src/core/`
(import, masking, model gateway, storage) with its own rubric and inputs. **It must not use this
stage's scores, ranks or bands as input**: the two stages judge different things, and reusing scores
would carry this stage's errors forward.
