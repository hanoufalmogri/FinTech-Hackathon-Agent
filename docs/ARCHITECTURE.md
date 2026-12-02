# Architecture

How the code is organised. `tests/schema.test.ts` fails if the list below and the files in `src/`
differ, so this page always matches the code.

## Code layout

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

## Shared core

`src/core/` holds the code the later in-person-phase agent can reuse with its own rubric and inputs:
the export reader, masking and the privacy gate, the model gateway and run storage. That agent must
not use this stage's scores as input ([SHORTLIST.md](SHORTLIST.md)).

All model traffic goes through `src/core/model.ts`, which applies the endpoint policy and the final
privacy gate on the exact request bytes.
