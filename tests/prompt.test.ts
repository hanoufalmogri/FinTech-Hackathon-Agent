import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { challengeContext } from '../src/challenges.ts';
import { importCsv, maskingIdentities } from '../src/core/import.ts';
import { invoke } from '../src/core/model.ts';
import { sanitizeSources } from '../src/core/privacy.ts';
import { fingerprint, PROMPT_VERSION, requestBody, systemPrompt } from '../src/prompt.ts';
import { catalog, draftRubric, fixtureCsv, LOOPBACK, mockTransport } from './helpers.ts';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

// SHA-256 of the system prompt as it was before the refactor (one-line template string).
// Changing any prompt text must bump PROMPT_VERSION and update these hashes together.
const PINNED: Record<string, string> = {
  'evidence-only+context': 'd4e09b56c18974c1517a2ee5ff1d36ad852688e06016db36dcb42a70dae91399',
  'evidence-only': '865728dbd98111a4a5d888b1db2e028eda20a52abc2837fbabf82262e9e3e756',
  'rated+context': '4e25843b8383f1ff1da2aa950f3c5b268a069b549912bcf7ecaf5b1081b54738',
  rated: '066f8bf174de83fdc19028685bb8adbe9f4a3dcee2c113ab0f2ac838a79f05c8',
};

test('system prompt text is byte-identical to the pre-refactor prompt', () => {
  assert.equal(PROMPT_VERSION, 'team-review-v2');
  assert.equal(sha(systemPrompt(true, true)), PINNED['evidence-only+context']);
  assert.equal(sha(systemPrompt(true, false)), PINNED['evidence-only']);
  assert.equal(sha(systemPrompt(false, true)), PINNED['rated+context']);
  assert.equal(sha(systemPrompt(false, false)), PINNED.rated);
});

function build(): { hash: string; body: ReturnType<typeof requestBody> } {
  const result = importCsv(fixtureCsv);
  const team = result.teams[0];
  assert.ok(team);
  const context = challengeContext(team.sources, catalog);
  const body = requestBody(
    sanitizeSources(team.sources, maskingIdentities(team, result)),
    draftRubric,
    true,
    'm',
    context,
  );
  return { hash: fingerprint(body, draftRubric), body };
}

test('repeatability: the same input gives the same request hash and the same bytes', async () => {
  const first = build();
  const second = build();
  assert.equal(first.hash, second.hash);
  const transport = mockTransport();
  const result = importCsv(fixtureCsv);
  const team = result.teams[0];
  assert.ok(team);
  const identities = maskingIdentities(team, result);
  const context = challengeContext(team.sources, catalog);
  const baseline = requestBody([], draftRubric, true, 'm', context);
  for (const body of [first.body, second.body]) {
    await invoke(body, identities, {
      baseUrl: LOOPBACK,
      allowRemote: false,
      apiKey: '',
      timeoutMs: 1000,
      baseline,
      transport: transport.fetch,
    });
  }
  assert.equal(transport.bodies.length, 2);
  assert.equal(transport.bodies[0], transport.bodies[1]);
});
