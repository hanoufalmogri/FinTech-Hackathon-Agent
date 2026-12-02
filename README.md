# Dal × Barq Team Evaluator

Reviews team applications for the Dal × Barq FinTech Hackathon and helps organisers shortlist about
200 teams for the online phase.

## Overview

The evaluator reads the website's internal dashboard export and reviews each team against Barq's
official challenges. For every team it produces quoted evidence, a challenge-fit assessment and
questions for reviewers. Once the organisers approve the rubric, it also scores and ranks the teams
and proposes a shortlist.

Organisers make every decision. The tool writes a decisions file where they record their own
decision and reason for each team.

## Features

- **Reads the dashboard export directly.** One row per member; teams are grouped automatically.
- **Checks each idea against the official challenge text.** Every quote is verified word for word.
- **Masks names and contact details** before any model sees the text, in Arabic and English.
- **Runs on a local model.** Application answers never leave the machine.
- **Sends incomplete or unclear teams to human review** instead of scoring them.
- **Ranks teams in three bands** (clearly in, borderline, clearly out), with optional track and
  challenge quotas.
- **Keeps a full record behind every decision:** rank, criterion scores, quotes and versions.
- **Compares the agent with human reviewers** using blind rating packets and agreement statistics.

## Status

- The rubric is not approved yet, so the tool runs in evidence-only mode: no scores, no ranking.
- It has not yet been validated against human reviewers. See
  [docs/VALIDATION_PLAN.md](docs/VALIDATION_PLAN.md).

## Getting started

### Requirements

- Node.js 24 or later
- [Ollama](https://ollama.com), running on the same machine

### Installation

```bash
npm install
cp .env.example .env
npm run evaluate -- --input fixtures/applications.csv --demo
```

The last command runs the pipeline on six invented teams without calling a model: two are evaluated,
four go to human review. Then edit `.env` and set `LLM_MODEL` and `RETENTION_DAYS`
([Configuration](#configuration)).

### Local model

Start Ollama with a context window of at least 16k tokens. A smaller window silently cuts long
applications.

```bash
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
ollama pull qwen2.5:14b-instruct
```

Then set `LLM_MODEL=qwen2.5:14b-instruct` in `.env`. Model choice and timing:
[docs/LOCAL_MODEL.md](docs/LOCAL_MODEL.md).

## Usage

1. **Export** the internal CSV from the website dashboard. Not "Export for Barq": it has no `mobile`
   column and is refused.
2. **Preview** what will be sent. No model call; prints a preview hash. Check every
   `TEAM-xxx/preview.json` for names or contact details.
   `npm run evaluate -- --input export.csv --preview-redacted`
3. **Run** the model on the approved preview. Add `--resume data/run-ID` to retry failed teams.
   `npm run evaluate -- --input export.csv --allow-model --approve-preview HASH`
4. **Read** each team's `report.txt` ([reviewer guide](docs/REVIEWER_GUIDE.md)).
5. **Shortlist**, once the rubric is approved: `npm run shortlist -- --input data/run-ID`
6. **Export** a summary CSV: `npm run --silent export -- --format csv > summary.csv`
7. **Delete** one team's stored data, or every expired run:
   `npm run delete-team -- --team ORIGINAL_CODE` and `npm run prune`

Optional: `--manifest FILE` adds CVs (`--include-cvs`) and public GitHub READMEs (`--fetch-github`).
See [docs/OPERATIONS.md](docs/OPERATIONS.md).

### Columns the tool uses

| Use                      | Columns                                                         |
| ------------------------ | --------------------------------------------------------------- |
| Team evidence (masked)   | `team_idea`, `prototype_plan`, `worked_together_details`        |
| Challenge choice         | `track`, `challenge_1`, `challenge_2`                           |
| Member evidence (masked) | `team_role`, `responsibility`, `skills`, `best_project`         |
|                          | `hackathon_experience`, `fintech_experience`                    |
| Masking only, never sent | `name_ar`, `name_en`, `email`, `mobile`, `city`, `university`   |
|                          | `employer`, `team_name`, `profile_urls`                         |
| Local checks, never sent | `team_code`, `team_size`, `members_registered`, `team_complete` |
|                          | `is_leader`                                                     |

Every other column is never used. Full list: [docs/PRIVACY.md](docs/PRIVACY.md).

## Output

Each run is a private folder `data/run-…/`:

| File                                 | Contents                                                |
| ------------------------------------ | ------------------------------------------------------- |
| `metadata.json`                      | Alias-to-team-code mapping, expiry date, review list    |
| `TEAM-xxx/preview.json`              | The exact masked request sent to the model              |
| `TEAM-xxx/report.txt`                | Readable report for reviewers                           |
| `TEAM-xxx/report.json`               | The same report for tools                               |
| `TEAM-xxx/error.json`                | Failure reason code, if the team failed                 |
| `shortlist-…/decisions.csv`          | Rank, band, score; columns for the organiser's decision |
| `shortlist-…/needs-human-review.csv` | Teams the tool did not rank, with the reason            |
| `shortlist-…/decision-records.json`  | Per team: criterion scores, quotes, versions, summary   |
| `shortlist-…/summary.json`           | Spread across tracks, challenges and answer language    |

A `report.txt` from the synthetic fixture (`--demo` run, shortened):

```text
TEAM-002 | demo
Score: Not assigned

DEMO: no model assessment. This verifies the pipeline only.

SOURCE-1: Group public app-store reviews into themes so support teams can see recurring problems.
Self-reported source excerpt; not independently verified.

Questions:
What did each member personally build or test?

Human review required.
```

A model run adds the challenge assessment and, with an approved rubric, a 0–4 rating per criterion
with the matching anchor, missing evidence and contradictions.

## Configuration

Settings are read from `.env`.

| Variable                | Default                     | Description                            |
| ----------------------- | --------------------------- | -------------------------------------- |
| `LLM_BASE_URL`          | `http://127.0.0.1:11434/v1` | Model endpoint (Ollama)                |
| `LLM_MODEL`             | none                        | Model name; required for a model run   |
| `LLM_API_KEY`           | none                        | Not needed for a local Ollama endpoint |
| `LLM_TIMEOUT_MS`        | `60000`                     | Timeout in ms; `.env.example`: 180000  |
| `ALLOW_REMOTE_PROVIDER` | empty                       | `yes` allows a non-local endpoint      |
| `DATA_DIR`              | `data`                      | Where runs are stored                  |
| `RETENTION_DAYS`        | none (`--demo`: 1)          | Days to keep a run (1–365); required   |

`ALLOW_REMOTE_PROVIDER=yes` needs the organisers' written approval and an updated privacy notice.

- `config/rubric.json`: criteria, 0–4 anchors, weights and the `approved` flag.
- `config/challenges.json`: Barq's official tracks and challenges, with the source PDF's hash.
- `config/shortlist.json`: target (200), band sizes, tie-break order and quotas.

## How it works

```
Dashboard CSV ─► import & checks ─► mask ─► privacy gate ─► one model call ─► validate ─► report
                       │                                                                    │
                       ▼                                              (approved rubric)     ▼
              needs human review                         score & shortlist ─► organiser decision
```

- **Checks:** incomplete teams, conflicting rows and missing required answers go to human review.
- **Gate and validation:** the exact request is scanned for identifiers; every quote must exist in
  the masked text and every rating must match its anchor.
- **Shortlist:** weighted total, tie rule, bands and quotas
  ([docs/SHORTLIST.md](docs/SHORTLIST.md)).

### Project structure

<!-- layout:start -->

```text
src/core/errors.ts        Typed failure reason codes; messages never contain applicant content
src/core/schema.ts        Dashboard export columns and how every column is used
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

`src/core/` is shared code that the later in-person-phase agent can reuse.

## Privacy

- **Local by default.** Non-local endpoints are refused, and CVs are never sent to one.
- **Masking.** Names, name parts and spelling variants, contact details, team names, cities,
  universities and employers are hidden before the preview.
- **Final gate.** The exact request is scanned before sending; any known identifier blocks it.
- **Human preview.** A person reads every team's preview before a run is approved.
- **Retention.** Runs expire after `RETENTION_DAYS`; `prune` and `delete-team` remove stored data.

Details, including what masking cannot catch: [docs/PRIVACY.md](docs/PRIVACY.md).

## Documentation

- [Reviewer guide](docs/REVIEWER_GUIDE.md): reading a report and recording a decision.
- [Operations](docs/OPERATIONS.md): every command, manifests, calibration and benchmarks.
- [Shortlist](docs/SHORTLIST.md): ranking, tie rule, bands, quotas and decision records.
- [Privacy](docs/PRIVACY.md): fields, masking rules, retention and deletion.
- [Local model](docs/LOCAL_MODEL.md): recommended model, limits and timing.
- [Validation plan](docs/VALIDATION_PLAN.md): what must happen before real use.
- [Roadmap](docs/ROADMAP.md): statistical evaluation plan and design notes.
