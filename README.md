# Dal × Barq Team Evaluator

Reviews team applications for the Dal × Barq FinTech Hackathon and proposes a shortlist of about 200
teams for the online phase.

## Overview

The evaluator reads the website's internal dashboard export and checks each team's idea against
Barq's official challenges. For every team it reports quoted evidence, challenge fit and questions
for reviewers, scores it against the approved rubric, and ranks teams to propose a shortlist.

Organisers make every decision.

## Where it fits

```
Registration (13–26 Dec) ─► this tool: review & shortlist ~200 teams (27 Dec – 7 Jan)
                         ─► online phase ─► a separate agent: 30–50 teams
                         ─► in-person final (Riyadh, Feb 2027)
```

## Features

- Reads the dashboard export directly.
- Checks each idea against the official challenge text, with verified quotes.
- Sends incomplete or unclear teams to human review instead of scoring them.
- Ranks teams into three bands (clearly in, borderline, clearly out), with optional quotas.
- Keeps a record behind every decision: rank, scores, quotes and versions.
- Compares its ratings with human reviewers.
- Runs on a local model, or on Claude through Anthropic (approved), with names and contact details
  masked.

## Status

- Rubric `v2-2026-12` approved by the organisers and Barq.
- Before real use, the agent is compared with organisers' ratings on the first real applications
  ([validation plan](docs/VALIDATION_PLAN.md)).

## Criteria

Each criterion is rated 0–4 against written anchors. Score = sum of weight × rating / 4 (out of
100).

| Criterion                     | Weight | What it looks at                                     |
| ----------------------------- | -----: | ---------------------------------------------------- |
| Track and challenge relevance |     30 | How directly the idea addresses the chosen challenge |
| Feasibility of the idea       |     20 | A focused first version buildable in the hackathon   |
| Data and AI approach          |     20 | A suitable AI task using public or synthetic data    |
| Demonstrated execution        |     15 | Each member's own contribution to past work          |
| Team coverage                 |     15 | Roles, responsibilities and skills for the work      |

Ties are broken by the same order: relevance, feasibility, data and AI, execution, coverage.

Definitions and anchors: [config/rubric.json](config/rubric.json).

## Getting started

Requires Node.js 24+ and [Ollama](https://ollama.com).

```bash
npm install
cp .env.example .env
npm run evaluate -- --input fixtures/applications.csv --demo
```

The demo runs on six invented teams without a model. Then set `LLM_MODEL`, `LLM_TIMEOUT_MS` and
`RETENTION_DAYS` in `.env`.

### Local model

Start Ollama with at least 16384 tokens of context (32768 recommended):

```bash
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
```

Check the setup with the 7B model, then measure the 14B model:

```bash
ollama pull qwen2.5:7b-instruct
ollama pull qwen2.5:14b-instruct
```

- Memory: about 8 GB for 7B, 16 GB for 14B.
- Without a supported GPU, each team can take several minutes.
- More: [docs/LOCAL_MODEL.md](docs/LOCAL_MODEL.md).

## Usage

1. Export the **internal** CSV from the dashboard

2. Preview what will be sent, and check each `TEAM-xxx/preview.json`.

   ```bash
   npm run evaluate -- --input export.csv --preview-redacted
   ```

3. Run the model with the preview hash.

   ```bash
   npm run evaluate -- --input export.csv --allow-model --approve-preview HASH
   ```

   Retry failed teams only:

   ```bash
   npm run evaluate -- --input export.csv --allow-model --approve-preview HASH --resume data/run-ID
   ```

4. Read the reports ([reviewer guide](docs/REVIEWER_GUIDE.md)).

   ```bash
   cat data/run-ID/TEAM-001/report.txt
   ```

5. Propose the shortlist.

   ```bash
   npm run shortlist -- --input data/run-ID
   ```

6. Export a summary.

   ```bash
   npm run --silent export -- --format csv > summary.csv
   ```

7. Delete a team's data, or expired runs.

   ```bash
   npm run delete-team -- --team ORIGINAL_CODE
   npm run prune
   ```

CVs and GitHub READMEs are optional ([docs/OPERATIONS.md](docs/OPERATIONS.md)).

### Columns used

| Use                      | Columns                                                         |
| ------------------------ | --------------------------------------------------------------- |
| Team evidence            | `team_idea`, `worked_together_details`, `prototype_plan`¹       |
| Challenge choice         | `track`, `challenge_1`, `challenge_2`                           |
| Member evidence          | `responsibility`, `best_project`, `team_role`, `job_title`      |
|                          | `skills`, `hackathon_experience`, `fintech_experience`          |
| Masking only, never sent | `name_ar`, `name_en`, `email`, `mobile`, `city`, `university`   |
|                          | `employer`, `team_name`, `profile_urls`                         |
| Local checks, never sent | `team_code`, `team_size`, `members_registered`, `team_complete` |
|                          | `is_leader`                                                     |

¹ No longer asked (questions version 4); used only when an older row has it.

Required for a team to be evaluated: `team_idea`, and each member's `responsibility` and
`best_project`. Everything else may be empty without a penalty.

All other columns are ignored ([docs/PRIVACY.md](docs/PRIVACY.md)).

## Output

Each run is saved in `data/run-…/`:

| File                                 | Contents                                     |
| ------------------------------------ | -------------------------------------------- |
| `metadata.json`                      | Team mapping, expiry date, review list       |
| `TEAM-xxx/preview.json`              | Masked request sent to the model             |
| `TEAM-xxx/report.txt`                | Report for reviewers                         |
| `TEAM-xxx/report.json`               | Same report, machine-readable                |
| `TEAM-xxx/error.json`                | Failure reason, if any                       |
| `shortlist-…/decisions.csv`          | Ranking, with columns for the final decision |
| `shortlist-…/needs-human-review.csv` | Unranked teams and why                       |
| `shortlist-…/decision-records.json`  | Scores, quotes and versions per team         |
| `shortlist-…/summary.json`           | Spread across tracks, challenges, languages  |

<!-- TODO: replace this demo sample with a shortened report.txt from a real local-model run on the
synthetic fixture, and name the model. No successful model run exists in data/ yet. -->

Sample `report.txt` (synthetic `--demo` run, shortened):

```text
TEAM-002 | demo
Score: Not assigned

SOURCE-1: Group public app-store reviews into themes so support teams can see recurring problems.
Self-reported source excerpt; not independently verified.

Questions:
What did each member personally build or test?
```

A model run adds the challenge assessment and a 0–4 rating per criterion.

## Configuration

`.env` settings (default = value used when unset):

| Variable                 | Default                     | Description                          |
| ------------------------ | --------------------------- | ------------------------------------ |
| `LLM_BASE_URL`           | `http://127.0.0.1:11434/v1` | Model endpoint (local Ollama)        |
| `LLM_MODEL`              | none                        | Model name; required for a model run |
| `LLM_API_KEY`            | none                        | Not needed for Ollama                |
| `LLM_TIMEOUT_MS`         | `60000`                     | Per model call; local: 180000–600000 |
| `ALLOW_REMOTE_PROVIDER`  | none                        | `yes` allows a non-local endpoint    |
| `LLM_TEMPERATURE`        | `0`                         | Empty omits it (Claude 4.7+)         |
| `LLM_JSON_MODE`          | `true`                      | `false` for Anthropic                |
| `LLM_MAX_TOKENS`         | `5000`                      | 1000–64000; `16000` for Claude 5     |
| `LLM_VALIDATION_RETRIES` | `1`                         | 0–3 retries for an invalid report    |
| `DATA_DIR`               | `data`                      | Folder for run data                  |
| `RETENTION_DAYS`         | none                        | Days kept, 1–365; required           |

Both setups (local Ollama and Anthropic) are in `.env.example` and
[docs/PROVIDERS.md](docs/PROVIDERS.md).

Config files:

- `config/rubric.json`: criteria, anchors, weights, approval.
- `config/challenges.json`: Barq's official tracks and challenges.
- `config/shortlist.json`: target, bands, tie-break order, quotas.

## How it works

```
Dashboard CSV ─► import & checks ─► mask ─► privacy gate ─► one model call ─► validate ─► report
                       │                                                                    │
                       ▼                                              (approved rubric)     ▼
              needs human review                         score & shortlist ─► organiser decision
```

Code layout: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Privacy

- Local model by default; Claude through Anthropic is the approved remote provider.
- Names, contact details, team names and workplaces are masked before the model.
- A final check blocks any request that still contains a known identifier.
- A person reviews every preview before a run.
- Runs expire after `RETENTION_DAYS`; `prune` and `delete-team` remove data.

Details: [docs/PRIVACY.md](docs/PRIVACY.md).

## Documentation

- [Reviewer guide](docs/REVIEWER_GUIDE.md): reading reports and recording decisions.
- [Operations](docs/OPERATIONS.md): all commands and options.
- [Shortlist](docs/SHORTLIST.md): ranking, ties, bands, quotas.
- [Privacy](docs/PRIVACY.md): data use, masking, retention.
- [Local model](docs/LOCAL_MODEL.md): model choice, hardware, timing.
- [Providers](docs/PROVIDERS.md): request settings and the Anthropic setup.
- [Architecture](docs/ARCHITECTURE.md): code layout.
- [Validation plan](docs/VALIDATION_PLAN.md): steps before real use.
- [Roadmap](docs/ROADMAP.md): evaluation plan.
