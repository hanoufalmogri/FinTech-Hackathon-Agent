# Model providers

The tool talks to any OpenAI-compatible `/chat/completions` endpoint through `src/core/model.ts`.
The default is a local Ollama model ([LOCAL_MODEL.md](LOCAL_MODEL.md)). This page covers the
settings that differ between providers, and the Anthropic setup.

## Request settings

| Variable          | Unset  | Empty   | Set                             |
| ----------------- | ------ | ------- | ------------------------------- |
| `LLM_TEMPERATURE` | `0`    | omitted | a number from 0 to 2            |
| `LLM_JSON_MODE`   | `true` | `true`  | `false` omits `response_format` |
| `LLM_MAX_TOKENS`  | `5000` | `5000`  | an integer from 1000 to 64000   |

- With none of these set, the request is exactly what earlier versions sent, so Ollama runs and
  their preview hashes are unchanged.
- The settings are part of the request, so changing one needs a new `--preview-redacted` and a new
  preview hash.
- A reply wrapped in a ` ```json ` code fence is accepted. Any other text around the JSON is
  rejected, and the team gets `error.json`.
- `LLM_VALIDATION_RETRIES` (0–3, default 1): a report that fails validation is retried that many
  times in the same run, and `report.json` records the attempts. In scored-mode tests on Claude,
  about 1 in 3 first attempts failed validation and one retry fixed most. Provider errors are not
  retried; use `--resume`.

## Anthropic (approved remote provider)

Approved by the organisers and Barq. Masked application answers are sent to Anthropic, so the
applicant privacy notice must say so. CVs are always refused for a remote endpoint. The same block
is in `.env.example` as Setup B.

```bash
LLM_BASE_URL=https://api.anthropic.com/v1
LLM_MODEL=claude-opus-5-5
LLM_API_KEY=
ALLOW_REMOTE_PROVIDER=yes
LLM_JSON_MODE=false
LLM_TEMPERATURE=
LLM_MAX_TOKENS=16000
LLM_TIMEOUT_MS=300000
```

- `LLM_TEMPERATURE=` (empty) leaves temperature out. Claude 4.7 and later models reject a
  temperature below 1.
- `LLM_JSON_MODE=false`: the endpoint rejects `response_format: json_object`. The system prompt
  still asks for JSON only, and fenced replies are accepted.
- `LLM_MAX_TOKENS=16000` for Claude 5 models: they think before answering, and that thinking uses
  part of the limit. A lower limit can cut the reply off, and the team then fails validation.
- Put the API key in `LLM_API_KEY` in your own `.env` only, never in Git. It is sent as
  `Authorization: Bearer`.
- Every run prints a warning that a non-local endpoint is in use.

Then preview and run as usual:

```bash
npm run evaluate -- --input fixtures/applications.csv --preview-redacted
npm run evaluate -- --input fixtures/applications.csv --allow-model --approve-preview HASH
```

## Ollama (local, default)

No request settings are needed. Leave `LLM_TEMPERATURE`, `LLM_JSON_MODE` and `LLM_MAX_TOKENS` unset.
See [LOCAL_MODEL.md](LOCAL_MODEL.md) for the model, context window and hardware.
