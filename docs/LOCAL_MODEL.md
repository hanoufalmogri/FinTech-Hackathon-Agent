# Local model

The default setup keeps application answers on the organiser's own machine, using Ollama's
OpenAI-compatible API at `http://127.0.0.1:11434/v1`. The approved remote alternative, Claude
through Anthropic, is in [PROVIDERS.md](PROVIDERS.md).

## Status

**No model has been run with this tool.** Every test uses a mocked transport. The recommendation
below is a starting point to try on synthetic data, not a validated choice. The tool's ratings are
unproven until the human comparison in [VALIDATION_PLAN.md](VALIDATION_PLAN.md) has been run and
passed with the chosen model.

Remote providers and request settings (`LLM_TEMPERATURE`, `LLM_JSON_MODE`, `LLM_MAX_TOKENS`):
[PROVIDERS.md](PROVIDERS.md).

## Recommended starting point

- **Model:** `qwen2.5:14b-instruct` in Ollama. Chosen because it handles Arabic and English and can
  return JSON. Start with `qwen2.5:7b-instruct` to check the setup end to end, then measure the 14B
  model. A 32B variant is likely better and needs roughly twice the memory and time.
- **Context window:** at least 16384 tokens; 32768 is recommended, for example
  `OLLAMA_CONTEXT_LENGTH=32768 ollama serve`. Ollama's default context is much smaller and
  **silently cuts long input**, which would drop applicant evidence without any error.
  - Measured on the synthetic fixture: one request is about 12,000 characters (system prompt about
    2,500, official challenge text and answers about 9,500). That is roughly 3,000–6,000 tokens,
    depending on how much is Arabic, plus up to 5,000 output tokens.
  - The tool refuses requests over 120,000 characters, which can exceed even 32768 tokens. Check the
    largest `preview.json` before a run.
- **Settings:** `LLM_BASE_URL=http://127.0.0.1:11434/v1`, `LLM_MODEL=qwen2.5:14b-instruct`,
  `LLM_TIMEOUT_MS` between 180000 and 600000 (the code default, 60000, is too short for most local
  models; 600000 is the maximum).

## Hardware

- **Memory (rough, 4-bit, 32768 context):** about 8 GB free for 7B, about 16 GB free for 14B.
- **Speed:** with a supported GPU (Apple silicon, or a recent NVIDIA card) expect tens of seconds to
  a couple of minutes per team. On a laptop without a supported GPU, each team can take several
  minutes; set `LLM_TIMEOUT_MS` to 600000 there.
- These are planning estimates, not measurements. Measure on the real machine (see Timing).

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

- 200 teams: about 1.7 s preview + 4.1 s run (≈ 21 ms per team).
- 500 teams: about 6.3 s preview + 14.5 s run (≈ 29 ms per team).
- 1,000 teams: about 19 s preview + 44 s run (≈ 44 ms per team).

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

Example only (assumptions, not measurements):

- With a supported GPU, 30–120 seconds per team: 500 teams in about 4–17 hours, 1,000 teams in about
  8–33 hours.
- Without one, 3–10 minutes per team: 500 teams in about 25–83 hours, 1,000 teams in about 2–7 days.

Screening runs 27 December – 7 January (12 days). The CPU-only case for 1,000 teams barely fits:
measure early, and prefer a machine with a supported GPU. A failure does not restart the batch:
re-run with `--resume data/run-ID` and only unfinished teams are processed.
