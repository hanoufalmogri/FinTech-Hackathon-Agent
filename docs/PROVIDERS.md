# Model providers

The tool talks to any OpenAI-compatible `/chat/completions` endpoint through `src/core/model.ts`.
The default is a local Ollama model ([LOCAL_MODEL.md](LOCAL_MODEL.md)). This page covers the
settings that differ between providers, and the Anthropic setup.

## Request settings

| Variable          | Unset  | Empty   | Set                             |
| ----------------- | ------ | ------- | ------------------------------- |
| `LLM_TEMPERATURE` | `0`    | omitted | a number from 0 to 2            |
| `LLM_JSON_MODE`   | `true` | `true`  | `false` omits `response_format` |
| `LLM_MAX_TOKENS`  | `5000` | `5000`  | an integer from 256 to 128000   |

- With none of these set, the request is exactly what earlier versions sent, so Ollama runs and
  their preview hashes are unchanged.
- The settings are part of the request, so changing one needs a new `--preview-redacted` and a new
  preview hash.
- A reply wrapped in a ` ```json ` code fence is accepted. Any other text around the JSON is
  rejected, and the team gets `error.json`.

## Anthropic (remote)

**A remote provider needs the organisers' written approval and an updated privacy notice for
applicants before any real application is sent.** Application answers leave the machine. CVs are
always refused for a remote endpoint. Try it on the synthetic fixture first.

```bash
LLM_BASE_URL=https://api.anthropic.com/v1
LLM_API_KEY=your-anthropic-api-key
LLM_MODEL=claude-opus-5-5
ALLOW_REMOTE_PROVIDER=yes
LLM_TEMPERATURE=
LLM_JSON_MODE=false
LLM_MAX_TOKENS=16000
LLM_TIMEOUT_MS=180000
```

- `LLM_TEMPERATURE=` (empty) leaves temperature out. Claude 4.7 and later models reject a
  temperature below 1.
- `LLM_JSON_MODE=false`: the endpoint rejects `response_format: json_object`. The system prompt
  still asks for JSON only, and fenced replies are accepted.
- `LLM_MAX_TOKENS=16000` for Claude 5 models: they think before answering, and that thinking uses
  part of the limit. A lower limit can cut the reply off, and the team then fails validation.
- The API key is sent as `Authorization: Bearer`. Keep it in `.env`, never in Git.
- Every run prints a warning that a non-local endpoint is in use.

Then preview and run as usual:

```bash
npm run evaluate -- --input fixtures/applications.csv --preview-redacted
npm run evaluate -- --input fixtures/applications.csv --allow-model --approve-preview HASH
```

## Ollama (local, default)

No request settings are needed. Leave `LLM_TEMPERATURE`, `LLM_JSON_MODE` and `LLM_MAX_TOKENS` unset.
See [LOCAL_MODEL.md](LOCAL_MODEL.md) for the model, context window and hardware.
