# Local model

Application answers and CVs must not go to an outside AI provider. The tool therefore defaults to a
model running on the organiser's own machine through Ollama's OpenAI-compatible API at
`http://127.0.0.1:11434/v1`.

## Status

**No model has been run with this tool.** Every test uses a mocked transport. The recommendation
below is a starting point to try on synthetic data, not a validated choice. The tool's ratings are
unproven until the human comparison in [VALIDATION_PLAN.md](VALIDATION_PLAN.md) has been run and
passed with the chosen model.

## Recommended starting point

- **Model:** `qwen2.5:14b-instruct` in Ollama. Chosen because it handles Arabic and English, can
  return JSON, and runs on a single machine with about 16 GB of free memory at the default 4-bit
  quantisation. A 32B variant is likely better and needs roughly twice the memory and time.
- **Context window:** set it to at least 16,384 tokens, preferably 32,768, for example
  `OLLAMA_CONTEXT_LENGTH=32768 ollama serve`. Ollama's default context is much smaller and
  **silently cuts long input**, which would drop applicant evidence without any error.
  - Measured on the synthetic fixture: one request is about 12,000 characters (system prompt about
    2,500, official challenge text and answers about 9,500). That is roughly 3,000–6,000 tokens,
    depending on how much is Arabic, plus up to 5,000 output tokens.
  - The tool refuses requests over 120,000 characters, which can exceed even 32,768 tokens. Check
    the largest `preview.json` before a run.
- **Settings:** `LLM_BASE_URL=http://127.0.0.1:11434/v1`, `LLM_MODEL=qwen2.5:14b-instruct`,
  `LLM_TIMEOUT_MS=180000` (raise it on slow hardware; the maximum is 600,000).

## Known limits

- Smaller local models follow long structured instructions less reliably than large hosted models.
  Expect some reports to fail validation (invented quotes, wrong anchor text, missing
  `challengeFit`). Failed teams get `error.json` with a reason code and can be retried with
  `--resume`; if a team keeps failing, a person reviews it.
- Temperature is 0, but local inference is not guaranteed to be bit-for-bit repeatable. Measure
  repeat-run stability with `npm run benchmark-shortlist` before relying on the ranking.
- Arabic quality varies by model. The validation sample must include Arabic-only teams.

## Timing

### Tool overhead (measured, mocked model)

`node scripts/measure-timing.ts N` runs N synthetic teams through import, masking, the privacy gate,
the preview and the full pipeline with a mocked model. Measured on an Intel Core i7-9750H laptop:

- 200 teams: about 1.6 s preview + 4.3 s run (≈ 22 ms per team).
- 500 teams: about 7.0 s preview + 13.4 s run (≈ 27 ms per team).
- 1,000 teams: about 18 s preview + 54 s run (≈ 54 ms per team).

The cost per team grows with batch size because every team is masked against every applicant's
identifiers. It stays small next to model time.

### Model time (must be measured)

Run the real local model on the synthetic fixture only, with the user's authorisation:

```sh
npm run evaluate -- --input fixtures/applications.csv --preview-redacted
# read the previews, then:
npm run evaluate -- --input fixtures/applications.csv --allow-model --approve-preview HASH
```

Each `report.json` records `durationMs` (the model call plus validation). Take the median across
teams.

### Estimate

Total ≈ teams × (median seconds per team) + tool overhead. Teams run one at a time.

Example only, assuming 30–120 seconds per team on a 14B model (an assumption, not a measurement):

- 500 teams: about 4–17 hours.
- 1,000 teams: about 8–33 hours.

Screening runs 27 December – 7 January, so even the slow case fits, but start early. A failure does
not restart the batch: re-run with `--resume data/run-ID` and only unfinished teams are processed.
