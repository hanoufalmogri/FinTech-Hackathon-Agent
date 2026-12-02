import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkEndpoint,
  DEFAULT_BASE_URL,
  invoke,
  REMOTE_WARNING,
  resolveEndpoint,
} from '../src/core/model.ts';
import { evaluate } from '../src/pipeline.ts';
import { requestBody } from '../src/prompt.ts';
import { draftRubric, root } from './helpers.ts';

test('the default endpoint is the local Ollama loopback address', () => {
  assert.equal(DEFAULT_BASE_URL, 'http://127.0.0.1:11434/v1');
  assert.deepEqual(resolveEndpoint({}), {
    baseUrl: DEFAULT_BASE_URL,
    remote: false,
    warning: null,
  });
  assert.equal(resolveEndpoint({ LLM_BASE_URL: 'http://localhost:8080/v1' }).remote, false);
});

test('non-loopback endpoints are refused without ALLOW_REMOTE_PROVIDER=yes', () => {
  for (const url of [
    'https://openrouter.ai/api/v1',
    'https://api.example.test/v1',
    'http://192.168.1.10:11434/v1',
    'http://127.0.0.1.example.test/v1',
  ]) {
    assert.throws(() => resolveEndpoint({ LLM_BASE_URL: url }), /Only a local/, url);
    assert.throws(
      () => resolveEndpoint({ LLM_BASE_URL: url, ALLOW_REMOTE_PROVIDER: 'true' }),
      /Only a local/,
      url,
    );
  }
});

test('an allowed remote endpoint needs HTTPS and always carries the approval warning', () => {
  const remote = resolveEndpoint({
    LLM_BASE_URL: 'https://api.example.test/v1',
    ALLOW_REMOTE_PROVIDER: 'yes',
  });
  assert.equal(remote.remote, true);
  assert.equal(remote.warning, REMOTE_WARNING);
  assert.match(REMOTE_WARNING, /written approval/);
  assert.match(REMOTE_WARNING, /privacy notice/);
  assert.throws(() => checkEndpoint('http://api.example.test/v1', true), /HTTPS/);
  assert.throws(() => checkEndpoint('https://user:pw@api.example.test/v1', true), /credentials/);
});

test('the gateway itself re-checks the endpoint before any network call', async () => {
  let calls = 0;
  const transport = (() => {
    calls++;
    return Promise.resolve(Response.json({}));
  }) as typeof fetch;
  const body = requestBody([], draftRubric, true, 'm');
  await assert.rejects(
    invoke(body, [], {
      baseUrl: 'https://api.example.test/v1',
      allowRemote: false,
      apiKey: '',
      timeoutMs: 1000,
      baseline: body,
      transport,
    }),
    /Only a local/,
  );
  assert.equal(calls, 0);
});

test('CV input is refused for remote endpoints even when explicitly requested', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-cv-remote-'));
  try {
    await assert.rejects(
      evaluate({
        input: join(root, 'fixtures/applications.csv'),
        rubricPath: join(root, 'config/rubric.json'),
        catalogPath: join(root, 'config/challenges.json'),
        dataDir: dir,
        retentionDays: 1,
        mode: 'preview',
        evidenceOnly: true,
        fetchGithub: false,
        includeCvs: true,
        env: { LLM_BASE_URL: 'https://api.example.test/v1', ALLOW_REMOTE_PROVIDER: 'yes' },
        log: () => undefined,
      }),
      /CVs are never sent to a remote endpoint/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('.env.example defaults to the local endpoint and does not mention OpenRouter', async () => {
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(join(root, '.env.example'), 'utf8');
  assert.match(text, /^LLM_BASE_URL=http:\/\/127\.0\.0\.1:11434\/v1$/mu);
  assert.ok(!/openrouter/iu.test(text));
});
