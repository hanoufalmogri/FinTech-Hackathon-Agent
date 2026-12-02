# Dal × Barq Team Evaluator

Reviews team applications for the Dal × Barq FinTech Hackathon and helps organisers shortlist about
200 teams for the online phase.

<div dir="rtl">

**نبذة:** تراجع هذه الأداة طلبات الفرق المشاركة في هاكاثون دال × برق للتقنية المالية، وتقارن فكرة كل
فريق بنصوص التحديات الرسمية لبرق، وتقدّم للمنظمين الأدلة المقتبسة من الطلب ومدى ملاءمة الفكرة للتحدي
وأسئلةً للمراجعة، ثم تقترح قائمة مختصرة بنحو مئتي فريق بعد اعتماد معايير التقييم.

القرار النهائي للمنظمين وحدهم؛ فالأداة لا تقبل أي فريق ولا ترفضه ولا تتواصل معه.

تعمل الأداة افتراضيًا على نموذج محلي، فتبقى إجابات المتقدمين على جهاز المنظم، وتُخفى الأسماء وبيانات
التواصل قبل أي معالجة.

</div>

## Overview

The evaluator reads the website's internal dashboard export and reviews each team against Barq's
official challenges. For every team it produces quoted evidence, a challenge-fit assessment and
questions for reviewers. Once the organisers approve the rubric, it also scores and ranks the teams
and proposes a shortlist.

Organisers make every decision. The tool writes a decisions file where they record their own
decision and reason for each team.

## Where it fits

```
Registration (13–26 Dec) ─► this tool: review & shortlist ~200 teams (27 Dec – 7 Jan)
                         ─► online phase ─► a separate agent: 30–50 teams
                         ─► in-person final (Riyadh, Feb 2027)
```

The tool proposes; it never makes the final decision at any stage.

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

Install, create your settings file, and try the pipeline on synthetic data:

```bash
npm install
cp .env.example .env
npm run evaluate -- --input fixtures/applications.csv --demo
```

The demo runs on six invented teams without calling a model: two are evaluated, four go to human
review. Then edit `.env` and set `LLM_MODEL`, `LLM_TIMEOUT_MS` and `RETENTION_DAYS`
([Configuration](#configuration)).

### Local model

Start Ollama with a context window of at least 16384 tokens; 32768 is recommended. A smaller window
silently cuts long applications.

```bash
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
```

Start with the 7B model to check the setup, then measure the 14B model:

```bash
ollama pull qwen2.5:7b-instruct
ollama pull qwen2.5:14b-instruct
```

- **Memory:** roughly 8 GB free for 7B and 16 GB free for 14B (4-bit, 32768 context).
- **Speed:** on a laptop without a supported GPU, each team can take several minutes. Set
  `LLM_TIMEOUT_MS` accordingly.
- Details and timing: [docs/LOCAL_MODEL.md](docs/LOCAL_MODEL.md).

## Usage

1. Export the **internal** CSV from the website dashboard. Do not use "Export for Barq": it has no
   `mobile` column and is refused.

2. Preview exactly what will be sent. No model call; it prints a preview hash.

   ```bash
   npm run evaluate -- --input export.csv --preview-redacted
   ```

   Check every `TEAM-xxx/preview.json` for names or contact details before going on.

3. Run the model on the approved preview.

   ```bash
   npm run evaluate -- --input export.csv --allow-model --approve-preview HASH
   ```

   If some teams fail, run the same command again with the run folder to retry only those teams.

   ```bash
   npm run evaluate -- --input export.csv --allow-model --approve-preview HASH --resume data/run-ID
   ```

4. Read each team's report. The [reviewer guide](docs/REVIEWER_GUIDE.md) explains every section.

   ```bash
   cat data/run-ID/TEAM-001/report.txt
   ```

5. Propose the shortlist, once the rubric is approved.

   ```bash
   npm run shortlist -- --input data/run-ID
   ```

6. Export a summary of every run as CSV.

   ```bash
   npm run --silent export -- --format csv > summary.csv
   ```

7. Delete one team's stored data, or every run past its retention date.

   ```bash
   npm run delete-team -- --team ORIGINAL_CODE
   npm run prune
   ```

Optional CVs and public GitHub READMEs come from a local manifest
([docs/OPERATIONS.md](docs/OPERATIONS.md)):

```bash
npm run evaluate -- --input export.csv --preview-redacted --manifest manifest.json --include-cvs
```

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

<!-- TODO: replace this demo sample with a shortened report.txt from a real local-model run on the
synthetic fixture (challenge assessment, 2–3 evidence quotes, unknowns, questions), and name the
model. No successful model run exists in data/ yet. -->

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

Settings are read from `.env`. The default is what the code uses when a variable is unset.

| Variable                | Default                     | Description                          |
| ----------------------- | --------------------------- | ------------------------------------ |
| `LLM_BASE_URL`          | `http://127.0.0.1:11434/v1` | Model endpoint (local Ollama)        |
| `LLM_MODEL`             | none                        | Model name; required for a model run |
| `LLM_API_KEY`           | none                        | Bearer token; not needed for Ollama  |
| `LLM_TIMEOUT_MS`        | `60000`                     | Per model call; local: 180000–600000 |
| `ALLOW_REMOTE_PROVIDER` | none                        | `yes` allows a non-local endpoint    |
| `DATA_DIR`              | `data`                      | Folder for run data                  |
| `RETENTION_DAYS`        | none                        | Days kept, 1–365; required (demo: 1) |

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

Code layout: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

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
- [Local model](docs/LOCAL_MODEL.md): recommended model, hardware, limits and timing.
- [Architecture](docs/ARCHITECTURE.md): code layout and the shared `src/core/` folder.
- [Validation plan](docs/VALIDATION_PLAN.md): what must happen before real use.
- [Roadmap](docs/ROADMAP.md): statistical evaluation plan and design notes.
