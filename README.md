# Dal × Barq Team Evaluator

Reviews team applications for the Dal × Barq FinTech Hackathon and proposes a shortlist of about 200
teams for the online phase.

## Overview

The evaluator reads the website's internal dashboard export and checks each team's idea against
Barq's official challenges. For every team it reports quoted evidence, challenge fit and questions
for reviewers. Once the rubric is approved, it also scores, ranks and proposes a shortlist.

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
- Runs on a local model with names and contact details masked.

## Status

- Rubric not yet approved: evidence only, no scores or ranking.
- Not yet validated against human reviewers ([validation plan](docs/VALIDATION_PLAN.md)).

## Draft criteria

Each criterion is rated 0–4 against written anchors. Weights are set by the organisers on approval.

| Criterion                     | What it looks at                                            |
| ----------------------------- | ----------------------------------------------------------- |
| Demonstrated execution        | Each member's own contribution to relevant past work        |
| Track and challenge relevance | How directly the idea addresses the chosen Barq challenge   |
| Prototype feasibility         | A manageable deliverable and a way to test it               |
| Data and AI approach          | A suitable AI task using public or synthetic data           |
| Team coverage                 | Roles, responsibilities and skills against the planned work |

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

1. Export the **internal** CSV from the dashboard ("Export for Barq" is refused).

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

5. Propose the shortlist (approved rubric only).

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
| Team evidence            | `team_idea`, `prototype_plan`, `worked_together_details`        |
| Challenge choice         | `track`, `challenge_1`, `challenge_2`                           |
| Member evidence          | `team_role`, `responsibility`, `skills`, `best_project`         |
|                          | `hackathon_experience`, `fintech_experience`                    |
| Masking only, never sent | `name_ar`, `name_en`, `email`, `mobile`, `city`, `university`   |
|                          | `employer`, `team_name`, `profile_urls`                         |
| Local checks, never sent | `team_code`, `team_size`, `members_registered`, `team_complete` |
|                          | `is_leader`                                                     |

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

A model run adds the challenge assessment and, once approved, a 0–4 rating per criterion.

## Configuration

`.env` settings (default = value used when unset):

| Variable                | Default                     | Description                          |
| ----------------------- | --------------------------- | ------------------------------------ |
| `LLM_BASE_URL`          | `http://127.0.0.1:11434/v1` | Model endpoint (local Ollama)        |
| `LLM_MODEL`             | none                        | Model name; required for a model run |
| `LLM_API_KEY`           | none                        | Not needed for Ollama                |
| `LLM_TIMEOUT_MS`        | `60000`                     | Per model call; local: 180000–600000 |
| `ALLOW_REMOTE_PROVIDER` | none                        | `yes` allows a non-local endpoint    |
| `LLM_TEMPERATURE`       | `0`                         | Empty omits it (Claude 4.7+)         |
| `LLM_JSON_MODE`         | `true`                      | `false` for Anthropic                |
| `LLM_MAX_TOKENS`        | `5000`                      | `16000` for Claude 5 models          |
| `DATA_DIR`              | `data`                      | Folder for run data                  |
| `RETENTION_DAYS`        | none                        | Days kept, 1–365; required           |

Remote providers such as Anthropic: [docs/PROVIDERS.md](docs/PROVIDERS.md).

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

- Local model by default; remote endpoints need explicit approval.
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
