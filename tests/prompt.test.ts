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

// SHA-256 of each system prompt variant for team-review-v3. Changing any prompt text must
// bump PROMPT_VERSION and update these hashes together. v3 added one sentence to the
// official-challenge rules (unclear fit => null relevance), so only the "+context" variants
// differ from v2; the other two are still byte-identical to the original prompt.
const PINNED: Record<string, string> = {
  'evidence-only+context': 'd03e43eba4441ffbefd6bef7b5f0721b73c94f6172cec61952dd6a711b559b23',
  'evidence-only': '865728dbd98111a4a5d888b1db2e028eda20a52abc2837fbabf82262e9e3e756',
  'rated+context': '2e4f615837834883bda827659afd9404e16e05c6b02a500a5383542f16fdca34',
  rated: '066f8bf174de83fdc19028685bb8adbe9f4a3dcee2c113ab0f2ac838a79f05c8',
};

test('system prompt text matches the pinned hashes for its version', () => {
  assert.equal(PROMPT_VERSION, 'team-review-v3');
  assert.equal(sha(systemPrompt(true, true)), PINNED['evidence-only+context']);
  assert.equal(sha(systemPrompt(true, false)), PINNED['evidence-only']);
  assert.equal(sha(systemPrompt(false, true)), PINNED['rated+context']);
  assert.equal(sha(systemPrompt(false, false)), PINNED.rated);
});

test('the prompt states the unclear-fit rule for the relevance criterion', () => {
  for (const evidenceOnly of [true, false]) {
    assert.ok(
      systemPrompt(evidenceOnly, true).includes(
        'If challengeFit.status is needs_clarification, the problem rating MUST be null with a ' +
          'missing-evidence explanation.',
      ),
    );
  }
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
