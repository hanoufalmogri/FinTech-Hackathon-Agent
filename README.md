# Dal × Barq Team Evaluator

A command-line tool that helps the organisers of the Dal × Barq FinTech hackathon review team
applications and propose a shortlist of about 200 teams for the online qualification phase.

## Status — read this first

- **Unvalidated.** The tool has never been run on a real model or on real applications. Every test
  uses synthetic data and a mocked model.
- **Rubric unapproved.** `config/rubric.json` has `approved: false` and every weight is `null`.
  Until the organisers approve criteria, anchors and weights, the tool only collects evidence: no
  ratings, no scores, no ranking.
- **Shortlist settings unset.** Band sizes, tie-break order and quotas in `config/shortlist.json`
  are placeholders for the organisers to decide.
- **Ratings are unproven** until the human comparison in
  [docs/VALIDATION_PLAN.md](docs/VALIDATION_PLAN.md) has been run and passed.

## What it does

- Reads the website's **internal** dashboard export (one row per member) and groups members into
  teams.
- Sends teams with incomplete registrations, conflicting rows or missing required answers to a
  **needs human review** list instead of evaluating them.
- Masks names, name parts, contact details, team names, cities, universities and employers, then
  blocks any request where a known identifier or contact pattern survives.
- Writes a redacted preview of every request. A model run needs the hash of that reviewed preview.
- Makes one call per team to a **local** model, then checks every quote against the masked source
  text and every rating against the rubric's anchors and Barq's official challenge text.
- With an approved rubric: computes a weighted score, ranks teams with a documented tie rule, splits
  them into three bands and writes a decisions CSV for the organisers to fill in.

## What it does not do

- It does not accept, reject, notify or contact anyone, and it never writes to the website or its
  database.
- It does not treat a missing answer as zero: an unassessable criterion means "not enough evidence",
  and such a team goes to human review rather than being ranked.
- It does not use status, demographics, education, years of experience, marketing fields or dates
  (full list in [docs/PRIVACY.md](docs/PRIVACY.md)).
- It does not choose the 30–50 teams for the in-person phase. That is a separate, later agent which
  must not use this stage's scores as input.

## Run it locally

Requires Node.js 24+.

```sh
npm install
npm test && npm run typecheck && npm run lint && npm run format:check
npm run evaluate -- --input fixtures/applications.csv --demo
npm run evaluate -- --input fixtures/applications.csv --preview-redacted
```

`--demo` and `--preview-redacted` make no model call. For a real run, read
[docs/OPERATIONS.md](docs/OPERATIONS.md) and [docs/LOCAL_MODEL.md](docs/LOCAL_MODEL.md) first.

## Privacy model and its limits

- The default model endpoint is the local loopback address `http://127.0.0.1:11434/v1` (Ollama). Any
  other endpoint is refused unless `ALLOW_REMOTE_PROVIDER=yes` is set. That needs the organisers'
  written approval and an updated privacy notice. CVs are off by default, need `--include-cvs`, and
  are always refused for a non-local endpoint.
- **Masking cannot catch** nicknames or name spellings that are not in the export, a name glued into
  a longer lower-case word (`nouraalotaibi`), rare achievements ("the only woman to win the 2025 X
  award"), and indirect clues (a small employer, a named relative, a unique project). The gate only
  knows the identifiers it was given.
- **The redacted preview is mandatory.** A person must read every team's preview before approving a
  run.

Details: [docs/PRIVACY.md](docs/PRIVACY.md).

## Documents

- [docs/REVIEWER_GUIDE.md](docs/REVIEWER_GUIDE.md) — for organisers: reading a report and recording
  a decision.
- [docs/SHORTLIST.md](docs/SHORTLIST.md) — ranking, tie rule, bands, quotas, decision records.
- [docs/VALIDATION_PLAN.md](docs/VALIDATION_PLAN.md) — what must happen before real use.
- [docs/PRIVACY.md](docs/PRIVACY.md) — fields, masking rules, retention and deletion.
- [docs/LOCAL_MODEL.md](docs/LOCAL_MODEL.md) — recommended local model, limits and timing.
- [docs/OPERATIONS.md](docs/OPERATIONS.md) — every command, saved files, calibration, benchmark.
- [docs/ROADMAP.md](docs/ROADMAP.md) — statistical evaluation roadmap and design notes.

## Repository layout

`tests/schema.test.ts` fails if this list and the files in `src/` differ.

<!-- layout:start -->

```text
src/core/errors.ts        Typed failure reason codes; messages never contain applicant content
src/core/schema.ts        Dashboard export header and how every column is used
src/core/types.ts         Team, member, source and review-flag types
src/core/import.ts        Internal export reader, team grouping, review flags
src/core/identity.ts      Masking dictionary: names, name parts, variants, organisations
src/core/privacy.ts       Masking and the final privacy gate
src/core/model.ts         The only path to a model: endpoint policy, gate, invocation
src/core/http.ts          Size-bounded response reading
src/core/sources.ts       Optional CVs (local PDF) and GitHub READMEs from a manifest
src/core/reports.ts       Private run storage, metadata, deletion, retention, CSV cells
src/domain.ts             Rubric and model-report schemas, structural validation
src/challenges.ts         Official challenge catalog and grounding checks
src/prompt.ts             System prompt sections, version, request body
src/report.ts             Stored report schema and readable report text
src/scoring.ts            Weighted score arithmetic
src/pipeline.ts           Evaluation orchestration, preview approval, resumable batches
src/shortlist.ts          Ranking, tie rule, bands, quotas, decision records
src/shortlist-validation.ts  Overlap, weight sensitivity and repeat-run checks
src/analysis.ts           Agreement statistics, bootstrap, repeatability, sensitivity
src/calibration.ts        Blind human-rating packets and comparisons
src/benchmark.ts          Human-reference benchmark of saved reports
src/cli.ts                Command-line entry point
```

<!-- layout:end -->

`src/core/` holds code the in-person-phase agent can reuse with its own rubric and inputs.
