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

// SHA-256 of each system prompt variant for team-review-v4. Changing any prompt text must
// bump PROMPT_VERSION and update these hashes together. v4 added the "no prototype plan was
// asked" rule to the evidence rules, so every variant changed.
const PINNED: Record<string, string> = {
  'evidence-only+context': '5fe1185da4bbbec327b60c9da06f71da1612cec118b66789d4b143e96f474fd8',
  'evidence-only': 'ab20b766f39526b8299457fcb79508c2496c2cd97123d541185d46efb73c512c',
  'rated+context': 'ed690238c2bda44eddf0a1806eb239e14616f26f76a62eb4831e2c7aa30b772f',
  rated: 'c5b8fcf657a7f2df278ed4c6758da526f1c7f9e9104e839218d8b1983c31926e',
};

test('system prompt text matches the pinned hashes for its version', () => {
  assert.equal(PROMPT_VERSION, 'team-review-v4');
  assert.equal(sha(systemPrompt(true, true)), PINNED['evidence-only+context']);
  assert.equal(sha(systemPrompt(true, false)), PINNED['evidence-only']);
  assert.equal(sha(systemPrompt(false, true)), PINNED['rated+context']);
  assert.equal(sha(systemPrompt(false, false)), PINNED.rated);
});

test('the prompt says a missing prototype plan is never evidence against the team', () => {
  for (const [evidenceOnly, context] of [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ] as const) {
    assert.ok(
      systemPrompt(evidenceOnly, context).includes(
        'The team was not asked for a prototype plan, so a missing prototype_plan is never ' +
          'evidence against the team',
      ),
    );
  }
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
