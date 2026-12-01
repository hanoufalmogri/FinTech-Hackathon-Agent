# Dal × Barq Team Evaluator

An independent TypeScript tool for evidence-based review of teams applying to the Dal × Barq AI and fintech hackathon.

It turns team applications and optional supporting material into traceable criterion ratings, a provisional score out of 100 when the rubric permits it, and questions for human review. Organizers make every selection decision.

**Project status: runnable CLI MVP.** CSV import, privacy masking and request gating, local PDF extraction, optional public GitHub README retrieval, one-call model integration, validated reports, deterministic scoring, CSV export, retention/deletion commands and statistical calibration tools are implemented. Tested with synthetic data and a mocked provider. No live model or real applicant data has been used. Criteria and weights remain unapproved; the default is evidence-only reporting.

## Challenge-grounded evaluation (v2)

The evaluator now loads `config/challenges.json`, containing all nine official challenge descriptions from the supplied **Tracks and Challenges** PDF. The catalog records its source filename and SHA-256 hash. It includes the actual problem, official question, suggested data and the no-real-customer-data constraint. Suggested datasets remain examples, never requirements.

Every v2 model request includes this catalog, selected track and primary/secondary challenges. Unknown codes or a track/challenge mismatch require clarification. The report must quote the exact official question and cite application idea/plan evidence for an alignment assessment. A suggested alternative challenge is advisory and never changes the application's selection.

Numeric criterion ratings must include the exact selected anchor, a concise evidence-to-anchor explanation, missing information and contradictions. Unknown evidence remains null. Relevance ratings must be consistent with alignment status. Current application, CV and README sources are labeled self-reported; they cannot establish independently verified results. These checks establish structural consistency, not that an interpretation is correct.

The relevance criterion has been made explicit in `draft-v2`. All weights remain unset and `approved` remains false. Default evidence-only reports include challenge alignment but no numeric total. The normal workflow still uses one model call; a skeptical second reviewer is deferred until baseline human comparisons show a need.

### Human-reference benchmark workflow

After generating a v2 live report run, create a reference template locally (use restricted permissions for redirected output):

```sh
umask 077
npm run --silent benchmark-init -- --input data/run-YOUR-RUN-ID > data/benchmark.json
```

The template contains report paths and aliases, not names. Organizers fill `expectedFit`, optional criterion `ratings`, and `referenceRationale` from independent human review. Keep original reviewer worksheets as well as any adjudicated reference. Assign `split` to `calibration` or `holdout` before tuning, and put all variants of the same team in the same `family`. Set `equivalenceReviewed` only after confirming that a language/style variant preserves the relevant meaning. Keep `referenceStatus` as `draft` until references are finalized.

```sh
npm run benchmark -- --input data/benchmark.json --split calibration
npm run benchmark -- --input data/benchmark.json --split holdout
```

Holdout evaluation requires `referenceStatus: human_reviewed`. It must not become a prompt-tuning set. The offline command makes no model calls. It validates report/context versions and evidence structure, reports invalid cases separately, computes challenge-fit confusion counts, compares numeric criteria when available and measures differences between reviewed variants. Intervals are suppressed when team-family variants would violate independent-team assumptions. A high agreement rate on a handful of valid cases is not proof of reliability; always inspect failed cases and sample coverage.

Demo reports are deliberately rejected as accuracy evidence. The synthetic benchmark tests verify the harness only. No human-rated benchmark dataset, live accuracy result, or approved few-shot teaching examples exist yet. Organizer-approved teaching examples should come only from the calibration split, not held-out cases.

A saved benchmark template or exported comparison is a separate artifact; delete it separately when removing applicant-derived data. The commands do not execute remote content or send applicant material anywhere.

## Run it now

Requires Node.js 24+. Open this folder itself in VS Code. There is no web server and no port conflict with the existing website.

```sh
npm install
npm test
npm run typecheck
npm run evaluate -- --input fixtures/applications.csv --demo
npm run analyze -- --input fixtures/calibration.json
npm run export -- --format csv
```

The synthetic demo calls no model and creates a labeled report with no score. The calibration fixture is invented example data, not evidence of evaluator accuracy.

### Live model setup

Copy `.env.example` to `.env` once. Set `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` where needed, and a deliberate `RETENTION_DAYS` value (1–365). A local compatible endpoint can use `http://127.0.0.1:11434/v1`. Never put credentials in chat or Git.

```sh
cp .env.example .env
# Edit .env locally, then prepare a preview:
npm run evaluate -- --input /absolute/path/applications.csv --preview-redacted
```

Open each generated `TEAM-xxx/preview.json`. Inspect the full request for names, contact details and indirect identifiers. To mask additional terms, add them to a local manifest's `redact` list and regenerate the preview. Review any quoted applicant text as untrusted data, not instructions.

After you have reviewed every team and authorized the configured provider to process the sanitized data, use the printed preview hash:

```sh
npm run evaluate -- --input /absolute/path/applications.csv --allow-model --approve-preview REVIEWED_HASH
```

Use the same manifest and flags for preview and evaluation. The hash binds the model, endpoint, rubric and sanitized requests. Input/configuration changes require a new preview. A pending rubric automatically selects evidence-only mode. To enable scores, the organizer must approve the definitions and anchors, set positive weights summing to 100, update the rubric version and set `approved` to `true`. The shipped anchors are drafts, not an approved selection policy.

### Optional local manifest

```json
[
  {
    "team_code": "FH-DEMO01",
    "member_email": "layan@example.test",
    "cv": "cvs/member.pdf",
    "redact": ["Additional name variant", "Private street address"],
    "github": "https://github.com/OWNER/REPOSITORY"
  }
]
```

Keep the manifest outside Git. CV paths resolve relative to it. Team code and member email must match the CSV; they are used locally, not sent to the model. `--manifest /path/manifest.json` enables local PDF extraction. Add `--fetch-github` explicitly to retrieve at most one named public repository README per manifest member. No GitHub network request occurs without that flag. README retrieval sends the repository identity to GitHub but not to the model. The current implementation does not inspect source code, private repositories, portfolio sites or team PPTX/image attachments.

### Saved data and cleanup

Each run is stored in a private `data/run-UUID/` folder:

- `metadata.json`: local team-code mapping, expiry and preview hash.
- `TEAM-xxx/preview.json`: the exact sanitized model request and warnings.
- `TEAM-xxx/report.json` and `report.txt`: validated machine-readable and readable reports.
- `TEAM-xxx/error.json`: generic failure marker; no provider payload or personal details.

Aliases are scoped to a run; use the run ID when joining exports or comparing records. Runs are immutable snapshots rather than a shared append-only JSONL database. No model cache or automatic retry is implemented. Re-running can make another billable request. Batch failures are isolated by team and yield a nonzero exit code.

```sh
npm run delete-team -- --team FH-DEMO01
npm run prune
npm run export -- --format csv
```

Deletion removes that team's stored previews/reports and mapping across runs. `prune` deletes expired run folders; schedule or run it yourself, as there is no background deletion service. Export excludes expired runs. Exports you saved elsewhere, original inputs, backups and provider retention are outside this cleanup. Protect redirected CSV exports yourself (`umask 077`); use `npm run --silent export` to omit npm's command banner.

### Statistics that run today

`npm run analyze -- --input fixtures/calibration.json` demonstrates the input schema. Supply one human reference and agent rating per team/criterion under `pairs`, repeated ratings under `repeats`, and explicit weight scenarios under `sensitivity`.

Implemented: criterion-level mean absolute error, signed differences, exact agreement, quadratic weighted kappa, repeatability mean/range/sample standard deviation, and per-team weighted totals under alternative scenarios. Ratings must be integers 0–4; missing assessments must be excluded and their missingness reported separately. Paired-team percentile bootstrap intervals are now calculated per criterion with a reproducible seed (2,000 replicates by default). Intervals are withheld below five paired teams; this is a computation guard, not a claim that five teams is enough for a study. Undefined kappa replicates are reported, and its interval is withheld when more than 5% are undefined. Shortlist overlap and automated counterfactual experiments remain follow-up work. It does not initiate model calls.

### Independent human calibration

Generate a fresh demo or reviewed evaluation run, then use the run directory printed by the command:

```sh
npm run calibrate -- --input data/run-YOUR-RUN-ID
```

Inside each `TEAM-xxx` folder this creates:

- `human-packet.txt`: the rubric anchors, sanitized application evidence and source limitations; no AI assessment or original team code.
- `reviewer-a.csv` and `reviewer-b.csv`: independent worksheets with blank ratings and rationale fields.

Reviewers should read the packet independently and fill only their own sheet. Use an integer 0–4 with a source-based rationale, or leave the rating blank for insufficient evidence. Do not put names or contact details in notes. Give each reviewer only their packet and their own sheet, not the entire run folder, which also contains the local mapping and AI reports. Re-running `calibrate` never overwrites existing worksheets.

After both reviewers finish:

```sh
npm run compare -- --input data/run-YOUR-RUN-ID
```

This prints reviewer agreement, agent-versus-each-reviewer agreement where scored reports exist, and missing-rating counts. Positive signed differences mean the second named rater rated higher. Reviewers are not silently averaged into a supposed ground truth. Demo and evidence-only runs have no agent ratings to compare; they still support human rubric calibration.

New runs store a rubric snapshot, so later edits to the rubric do not silently change the comparison. For older runs without a snapshot, pass the original rubric with `--rubric`; version mismatches are rejected. Worksheets must match the run, team, rubric version and criterion set. Run-local worksheets are removed with their team when using `delete-team`; separately copied worksheets and saved comparison exports need separate deletion.

Bootstrap intervals describe aggregate agreement uncertainty under a representative-team sampling assumption. They are exploratory, criterion-specific, and not simultaneous confidence statements, individual success probabilities, or evidence that the selection process is fair. Seed and replicate settings can be supplied in the analysis JSON:

```json
{"bootstrap": {"iterations": 2000, "seed": 42}, "pairs": []}
```

### Verification and limitations

`npm test` covers synthetic import validation, Arabic/English masking, final-request blocking, a single mocked model call, invalid output/provider errors, scoring, statistical arithmetic, local PDF extraction, and CLI preview/demo/export/deletion. `npm run typecheck` checks the TypeScript source.

Known limitations: redaction cannot reliably discover every unknown name or indirect identifier; manual preview is required. Pattern masking may also remove legitimate long numbers. The live provider and GitHub retrieval have not been verified against real accounts. No fairness or human calibration study has been completed. JSON errors are deliberately generic to avoid exposing applicant content; inspect sanitized inputs and configuration locally.

The sections below retain the design requirements and statistical roadmap. Features explicitly marked planned, proposed or acceptance requirements are not claims of completed implementation.


## Scope

This evaluator supports initial team selection. It does not judge completed hackathon projects, as a second evaluator will be created for this purpose.

- Start with an offline import of the dashboard's internal CSV export.
- Use one model call per team in a normal evaluation; perform preprocessing, validation and score calculation in code.
- Use one configurable OpenAI-compatible model endpoint, such as OpenRouter or a local Ollama endpoint.
- Save results independently and export them for organizer review.
- Never automatically accept, reject, change dashboard statuses, or send messages to applicants.

No replacement dashboard, five-agent architecture, vector database or orchestration framework is required for the MVP. Start with a batch CLI, TypeScript, a small set of dependencies, JSONL result storage and CSV exports. A separate database or API can be added when a concrete integration requires it.

## Evaluation unit: the team

Assess the capabilities the members collectively bring to the proposed work. Do not average individual CV scores, sum members' credentials, or reward teams simply for being larger.

Consider technical execution, data/AI work, product understanding, design and testing in relation to the team's proposed solution. Members may cover multiple responsibilities. Design, research and analysis can supply relevant evidence alongside code.

Registration screening, online qualification and final prototype judging require separate rubrics. Initial applications must not be treated as if teams have already built their hackathon solution.

## Inputs and import contract

### Existing dashboard export

The internal CSV contains one row per member with repeated team fields. Group by `team_code`; reject conflicting repeated team values rather than silently picking one. Validate duplicates and compare imported member counts with `members_registered` and `team_size`. An incomplete import must be flagged before evaluation.

Relevant current fields include:

| Level | Fields |
|---|---|
| Team | `team_code`, `team_name`, `track`, `challenge_1`, `challenge_2`, `team_size`, `members_registered`, `team_complete`, `team_idea` |
| Collaboration | `worked_together_before`, `worked_together_details` |
| Member | `team_role`, `skills`, `best_project`, `hackathon_experience`, `fintech_experience`, `profile_urls`, `profile_complete` |
| Supporting file | `team_file` — filename only, not file contents or a download link |

The **Export for Barq** variant can omit members based on sharing consent. Do not silently treat that filtered export as a complete team application. Prefer the internal export for authorized organizer review; partial team data requires clarification.

Names and contact fields may be used locally to build the masking dictionary. They are never model features. Existing status, organizer decisions and notes must also be excluded from model input to avoid leaking human judgments into scoring.

Support Arabic and English, UTF-8 BOMs, quoted multiline CSV cells and the export's spreadsheet-formula escaping. Preserve distinctions between empty fields, explicit negative answers and questions not present in older form versions.

### Proposed application additions

These questions are proposed separately for the website and are not assumed to exist in today's export:

- A more specific problem, intended user and initial solution description.
- Each member's own contribution, a difficulty encountered and the result of a past project.
- A small prototype scope and a plan for testing its usefulness.
- A public/synthetic data approach and the intended role of AI.
- Team responsibilities, capability gaps and support needed.
- An optional PDF CV per member.
- Availability confirmation only when event dates and requirements are finalized.

The import adapter must version its schema and handle old and new applications explicitly. Earlier applicants should receive an equal opportunity to provide newly requested information; missing legacy fields must not silently become zero scores.

### Optional CVs and supporting material

A CV is supporting evidence for application review only. It is not required, is not used for recruitment, and earns no points merely for being uploaded. The same achievement mentioned in the form and CV is counted once.

Planned CV input: a local text-based PDF, maximum 5 MB, linked to an opaque member identifier through a local manifest. Never assume a filename identifies the correct member. Extract text locally; do not send raw PDFs, images or metadata to the model. Scanned or unreadable PDFs require a local extraction/manual-review path, not an automatic cloud OCR fallback.

Application answers must be sufficient to complete a review without CV or GitHub. Missing optional material is not a failure, a negative criterion or an automatic review flag. An uploaded file that could not be read is reported as unavailable evidence, without penalizing the team.

### Optional GitHub evidence

Add bounded GitHub collection after the application-only pipeline works. Fetch only explicitly supplied, validated public GitHub references. Do not crawl arbitrary links, execute repositories, or infer permission to access private repositories.

Use relevant README/code excerpts and clearly label what was actually inspected. Repository metadata alone does not demonstrate code quality or authorship. Do not score followers, stars, account age or commit counts as skill. Attribute contributions cautiously.

GitHub handles necessarily reach GitHub during retrieval; they must not reach the model. Every fetched excerpt passes through the same local masking boundary as application and CV text. A GitHub error must not fail an otherwise usable application.

## Mandatory privacy boundary

**Mask every applicant's name and contact details locally before any text reaches any model. This is mandatory for cloud and local models, normal evaluation, retries, summaries, caches and statistical experiments. There is no production `--no-mask` option.**

Privacy is enforced in code at the model gateway, not merely requested in a prompt.

1. **Allowlist inputs.** Construct a minimal evidence object. Never serialize entire database rows, CSV records or raw parser output into a prompt.
2. **Separate identity.** Keep names, emails, phone numbers, original team codes and retrieval links in a restricted local identity mapping. Assign neutral aliases such as `TEAM-001`, `MEMBER-01` and `SOURCE-01`. Strip team names and other identifying labels from model input.
3. **Mask every source.** Cover supplied Arabic and English names, known name variants, email addresses, phone numbers including Arabic-Indic numerals, contact links, social handles, personal URLs, contact addresses and obvious personal identifiers. Inspect filenames, PDF metadata, repository paths, author signatures and quotations as well as body text. Only sanitized text is eligible for transmission.
4. **Minimize irrelevant attributes.** Exclude demographic fields, location, recruitment/sharing choices, marketing attribution, and institution/employer prestige signals. Preserve relevant project work without using personal background as a shortcut for capability.
5. **Check the final payload.** Scan the exact serialized request immediately before transmission for known identities and contact patterns. If a leak or unresolved redaction concern is detected, block the request and require local correction. Never fall back to sending raw text.
6. **Validate outputs.** Check replies for identifiers and fabricated quotations before saving or exporting. Store evidence pointers to sanitized sources. Never log raw provider request/response bodies or sensitive exceptions.

Masking is not guaranteed anonymization. Unlisted names, contextual details, rare achievements and indirect identifiers can remain. Automated scans cannot prove the absence of identifying information. Provide a local redacted-payload preview; uncertain material must be reviewed or excluded before transmission. Do not use another external model to redact raw personal data.

Additional requirements:

- Keep secrets and all applicant artifacts out of Git.
- Restrict local identity mappings, originals, reports and caches; avoid personal data in filenames and logs.
- Do not treat consent to share a profile with Barq as authorization to send it to an AI provider. Confirm the application-review processing basis and provider arrangements before real-data use.
- Store only sanitized payloads in model caches, if caching is enabled.
- Allow deletion by team across local mappings, reports and caches. Document that exported copies, backups and provider-side retention need separate handling.
- Set a retention period before importing real applications; no indefinite retention by default.
- No production applicant material is sent during development tests.

## Planned pipeline

```text
Internal CSV + optional local CVs + optional approved GitHub evidence
    -> validate and assemble complete teams
    -> extract text locally and assign source identifiers
    -> allowlist, mask identities and inspect the final payload
    -> ONE model call: evidence extraction + anchored criterion ratings
    -> validate structure, source references, quotes and score ranges
    -> calculate eligible totals deterministically in TypeScript
    -> save a versioned review report
    -> organizer reviews evidence and makes the decision
```

Treat every application, CV and repository excerpt as untrusted evidence. Embedded instructions cannot change the rubric or request tools. The model has no execution, messaging, database or browsing tools. Prompt-injection flags trigger review, not a score penalty or an accusation of misconduct.

Reject malformed outputs and unsupported source quotations. Evidence checks establish that a quotation exists, not that the applicant's claim is true. Distinguish self-reported claims, directly inspected artifacts and independently verified outcomes. Record unavailable or truncated sources so omitted text is not mistaken for missing capability.

## Rubric: pending organizer approval

Candidate dimensions to discuss, not finalized selection criteria:

| Candidate dimension | Evidence to examine |
|---|---|
| Demonstrated execution | Members' specific contributions and relevant completed work |
| Problem and challenge understanding | Intended user, concrete problem and connection to the chosen challenge |
| Prototype feasibility | Manageable scope, dependencies and a credible testing plan |
| Data and AI approach | Relevant AI task and a workable public/synthetic data strategy |
| Team coverage and collaboration plan | Responsibilities, complementary capabilities and acknowledged gaps |

Define each dimension and its boundaries to avoid double-counting. For example, past execution and future feasibility are related but different. Prior collaboration is context, not a prerequisite. Education prestige, writing polish, team size and optional file presence are not scoring criteria.

`config/rubric.json` is planned to contain the rubric version, approval state, criterion definitions, weights, behavioral anchors, required evidence and missing-evidence policy. Keep all weights unset until approved. Publish selection criteria to applicants before operational use.

Use an anchored ordinal scale, provisionally 0–4, with criterion-specific examples. A missing answer is `insufficient_evidence`, not zero. Define zero as an actual observed anchor, not a default for absent data.

For fully assessable criteria and approved weights summing to 100:

```text
team_score = sum(weight_i * rating_i / 4)
```

Compute and round the total in code. This weighting assumes the rubric's numeric scale is suitable for aggregation; it is a transparent decision convention, not a measured probability of success.

If a required criterion is unassessable, return `score: null`, explain the gap, and request human review. Do not silently impute zero or redistribute weights. Without an approved rubric, run in evidence-only mode and produce no total or ranked shortlist.

Availability, application completeness and confirmed eligibility rules are separate operational checks. Do not mix them into technical-quality scores or invent eligibility rules from draft event documents.

## Statistical evaluation plan

Statistical analysis is a first-class part of this project. It must assess the evaluation process, not create false precision around model judgments.

### Human calibration

- Begin with a small pilot, for example 20–30 varied teams, to refine anchors and estimate disagreement. This is a diagnostic pilot, not proof of validity or fairness.
- Include different challenge choices, team sizes, evidence levels, application languages and old/new form versions.
- Have two organizers independently rate the same sanitized evidence before seeing AI ratings or each other's ratings.
- Retain original ratings as well as any adjudicated reference. Human agreement is measured, not assumed.
- After rubric refinement, evaluate on a separate held-out sample. Do not report agreement on the tuning set as independent validation.

### Diagnostic roadmap

| Analysis | Method and interpretation |
|---|---|
| Reviewer agreement | Criterion-level agreement tables and an appropriate ordinal agreement statistic, such as weighted kappa for two raters; report sample size and uncertainty |
| Agent–reviewer agreement | Signed differences, mean absolute error and disagreement by criterion against the human reference; correlation alone is insufficient |
| Repeatability | Repeated uncached model evaluations of identical sanitized inputs; report per-team spread and criterion instability |
| Weight sensitivity | Recompute totals over documented plausible weight scenarios; examine ordering and shortlist overlap only when a human-approved shortlist rule exists |
| Missing evidence | Describe missingness by source, criterion and form version; keep evidence coverage distinct from ability |
| Counterfactual checks | Controlled synthetic name/contact substitutions before masking should yield equivalent sanitized payloads; Arabic/English or style variants require human confirmation that meaning is unchanged |
| Optional-source dependence | Remove CV/GitHub evidence and measure changes; distinguish loss of unique relevant evidence from an unjustified reward for having an attachment |

Keep privacy masking enabled in every experiment. Use fictional identities for masking tests; never expose real identities to a model to test bias.

Use paired comparisons for variants of the same team. If bootstrapping aggregate differences, resample teams while keeping their repeated runs and variants together. Repeated model calls are not independent new applicants. Report practical effect sizes, uncertainty and limitations rather than declaring fairness from a significance threshold.

Do not call a model's self-reported confidence a statistical confidence interval. A repeated-run range describes model variability; it is not a probability that the team will succeed. Historical acceptance decisions are not objective ground truth. Predictive validity would require separately defined future outcomes and a suitable study.

Version statistical protocols and predefine review thresholds after the pilot. Recheck behavior after changes to the model, prompt, rubric or masking rules. All experiment outputs are separate from operational reports; they never change application statuses.

## Planned outputs

One review report per team, including:

- Team alias and a local-only link back to the original application.
- Criterion ratings or `insufficient_evidence`, with reasons and source references.
- A deterministic 0–100 total only when permitted by the approved rubric.
- Relevant member contributions and team capability coverage, without individual rankings.
- Strengths, unresolved questions and factual limitations.
- Evidence coverage and source availability, reported separately from the total.
- Privacy, extraction, validation and human-review flags.
- Model identifier, provider, rubric/prompt/masking versions, sanitized input hash, timestamp, and token usage when reported by the provider.

Current MVP storage: private per-run JSON reports plus a CSV summary and readable team reports. Spreadsheet exports must neutralize formula injection. A richer Excel workbook can follow after the core workflow works.

Default exports use aliases. An organizer-only local mapping can restore team codes for reconciliation, without adding identities to model payloads. Every report is advisory; no automatic decision, notification or dashboard write-back is included.

## Planned configuration and commands

The main interfaces below are implemented. See the run instructions above for mandatory live-preview authorization:

```sh
npm run evaluate -- --input applications.csv --evidence-only
npm run evaluate -- --input applications.csv --rubric config/rubric.json
npm run evaluate -- --input applications.csv --preview-redacted
npm run analyze -- --input calibration.json
npm run export -- --format csv
npm test
```

`--preview-redacted` must stop before any model call and save its preview locally with restricted access. Standard evaluation always masks; this flag does not enable masking, it lets an organizer inspect it.

Proposed environment settings:

| Setting | Purpose |
|---|---|
| `LLM_BASE_URL` | OpenAI-compatible endpoint; HTTPS for remote providers |
| `LLM_API_KEY` | Server-side credential, omitted for compatible local setups that do not require it |
| `LLM_MODEL` | One explicitly configured model |
| `LLM_TIMEOUT_MS` | Bounded provider timeout |
| `GITHUB_TOKEN` | Optional public-repository retrieval credential |
| `DATA_DIR` | Restricted local storage outside tracked source |

Validate configuration before processing. No silent provider changes or fallback to unmasked input. Retries must be bounded, use the same privacy gateway, and record attempts. Skip reusable results only when sanitized input and all relevant versions match. Disable cache reuse for repeatability experiments.

## Proposed repository layout

```text
config/
  rubric.json          Pending/approved criteria, anchors, and weights
  evaluation.json      Statistical experiment settings
src/
  cli.ts               Batch and export entry points
  import.ts            Existing dashboard CSV adapter and team assembly
  sources.ts           Local CV extraction and optional GitHub retrieval
  privacy.ts           Identity mapping, masking and final-payload gate
  pipeline.ts          One-call evidence and rating workflow
  model.ts             Provider request boundary
  scoring.ts           Deterministic validated aggregation
  analysis.ts          Agreement, paired bootstrap, repeatability and sensitivity
  calibration.ts       Blinded human packets, worksheets and comparisons
  reports.ts           Local persistence and sanitized exports
tests/
  fixtures/            Synthetic data only
```

## Implementation acceptance checks

Before any real-data model call:

- Test Arabic/English names, contact formats, Arabic-Indic phone digits, handles, nested fields, filenames and names appearing only in extracted documents.
- Inspect the exact serialized outbound request using a mock provider; prove that known synthetic identifiers never cross the boundary.
- Test blocking for detected leaks and unresolved privacy flags, including retries and experiments.
- Test schema versions, mixed/incomplete exports, duplicate members and conflicting repeated team fields.
- Test missing optional sources without penalties, legacy unanswered fields, fabricated quotations, prompt injection, invalid JSON, provider errors and range violations.
- Test weight validation, deterministic calculation, missing-evidence handling, evidence deduplication and withholding totals under an unapproved rubric.
- Run the full synthetic import-to-report workflow with a mock provider; label demo/mock results explicitly.
- Verify that no code writes to the website repository or its database, sends applicant messages, or changes decisions.

## Next milestones

1. Agree on criterion definitions and scoring anchors; finalize weights separately.
2. Implement the CSV adapter and mandatory privacy gateway, with synthetic tests first.
3. Implement the one-model evidence/report workflow and deterministic scoring.
4. Add optional local CV support, then bounded GitHub evidence.
5. Run human calibration, repeatability and sensitivity analyses before operational selection.

