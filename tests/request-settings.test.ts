import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  chatRequest,
  DEFAULT_REQUEST_SETTINGS,
  invoke,
  resolveRequestSettings,
  stripCodeFence,
  type ChatRequest,
} from '../src/core/model.ts';
import { evaluate, type EvaluateOptions } from '../src/pipeline.ts';
import { fingerprint, requestBody } from '../src/prompt.ts';
import { draftRubric, LOOPBACK, root, syntheticReply } from './helpers.ts';

// ---------------------------------------------------------------------------------------
// Defaults stay exactly as before (Ollama)
// ---------------------------------------------------------------------------------------

test('defaults: unset settings give the same request bytes as earlier versions', () => {
  assert.deepEqual(resolveRequestSettings({}), DEFAULT_REQUEST_SETTINGS);
  assert.deepEqual(DEFAULT_REQUEST_SETTINGS, { temperature: 0, jsonMode: true, maxTokens: 5000 });
  assert.equal(
    JSON.stringify(chatRequest('m', [])),
    '{"model":"m","temperature":0,"max_tokens":5000,' +
      '"response_format":{"type":"json_object"},"messages":[]}',
  );
  const implicit = requestBody([], draftRubric, true, 'm');
  const explicit = requestBody([], draftRubric, true, 'm', undefined, resolveRequestSettings({}));
  assert.equal(fingerprint(implicit, draftRubric), fingerprint(explicit, draftRubric));
});

// ---------------------------------------------------------------------------------------
// One test per setting
// ---------------------------------------------------------------------------------------

test('LLM_TEMPERATURE: unset is 0, empty omits the field, numbers 0–2 are sent', () => {
  assert.equal(resolveRequestSettings({}).temperature, 0);
  const omitted = chatRequest('m', [], resolveRequestSettings({ LLM_TEMPERATURE: '' }));
  assert.ok(!('temperature' in omitted));
  assert.equal(
    chatRequest('m', [], resolveRequestSettings({ LLM_TEMPERATURE: '1' })).temperature,
    1,
  );
  assert.equal(resolveRequestSettings({ LLM_TEMPERATURE: '0.7' }).temperature, 0.7);
  for (const bad of ['abc', '-1', '2.5', 'NaN']) {
    assert.throws(() => resolveRequestSettings({ LLM_TEMPERATURE: bad }), /LLM_TEMPERATURE/, bad);
  }
});

test('LLM_JSON_MODE: true by default, false omits response_format', () => {
  for (const value of [undefined, '', 'true', 'TRUE']) {
    const body = chatRequest('m', [], resolveRequestSettings({ LLM_JSON_MODE: value }));
    assert.deepEqual(body.response_format, { type: 'json_object' }, String(value));
  }
  const off = chatRequest('m', [], resolveRequestSettings({ LLM_JSON_MODE: 'false' }));
  assert.ok(!('response_format' in off));
  for (const bad of ['no', '0', 'yes']) {
    assert.throws(() => resolveRequestSettings({ LLM_JSON_MODE: bad }), /LLM_JSON_MODE/, bad);
  }
});

test('LLM_MAX_TOKENS: 5000 by default, configurable integer 1000–64000', () => {
  assert.equal(resolveRequestSettings({}).maxTokens, 5000);
  assert.equal(resolveRequestSettings({ LLM_MAX_TOKENS: '' }).maxTokens, 5000);
  const body = chatRequest('m', [], resolveRequestSettings({ LLM_MAX_TOKENS: '16000' }));
  assert.equal(body.max_tokens, 16000);
  assert.equal(resolveRequestSettings({ LLM_MAX_TOKENS: '1000' }).maxTokens, 1000);
  assert.equal(resolveRequestSettings({ LLM_MAX_TOKENS: '64000' }).maxTokens, 64000);
  for (const bad of ['999', '64001', '1.5', '128000', 'many']) {
    assert.throws(() => resolveRequestSettings({ LLM_MAX_TOKENS: bad }), /LLM_MAX_TOKENS/, bad);
  }
});

// ---------------------------------------------------------------------------------------
// Replies wrapped in a code fence
// ---------------------------------------------------------------------------------------

test('a ```json code fence around the reply is removed before parsing', () => {
  assert.equal(stripCodeFence('```json\n{"a":1}\n```'), '{"a":1}');
  assert.equal(stripCodeFence('  ```JSON\r\n{"a":1}\r\n```  '), '{"a":1}');
  assert.equal(stripCodeFence('```\n{"a":1}\n```'), '{"a":1}');
  assert.equal(stripCodeFence('{"a":1}'), '{"a":1}');
  // Prose around a fence is not a bare reply: left as is, so parsing fails closed.
  const prose = 'Here you go:\n```json\n{"a":1}\n```';
  assert.equal(stripCodeFence(prose), prose);
});

test('invoke parses fenced replies and still rejects non-JSON', async () => {
  const body = requestBody([], draftRubric, true, 'm');
  const reply =
    (content: string): typeof fetch =>
    () =>
      Promise.resolve(Response.json({ choices: [{ message: { content } }] }));
  const options = {
    baseUrl: LOOPBACK,
    allowRemote: false,
    apiKey: '',
    timeoutMs: 1000,
    baseline: body,
  };
  const fenced = await invoke(body, [], { ...options, transport: reply('```json\n{"ok":1}\n```') });
  assert.deepEqual(fenced.raw, { ok: 1 });
  await assert.rejects(
    invoke(body, [], { ...options, transport: reply('Sure! {"ok":1}') }),
    /not JSON/,
  );
});

// ---------------------------------------------------------------------------------------
// Anthropic-style configuration end to end (mocked transport; nothing leaves the machine)
// ---------------------------------------------------------------------------------------

test('Anthropic-style settings reach the request and fenced replies are accepted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-provider-'));
  const calls: { url: string; headers: Record<string, string>; body: ChatRequest }[] = [];
  const transport = ((url: string, init?: RequestInit) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as ChatRequest;
    calls.push({ url, headers: init?.headers as Record<string, string>, body });
    const content = `\`\`\`json\n${JSON.stringify(syntheticReply(body, () => 2))}\n\`\`\``;
    return Promise.resolve(Response.json({ choices: [{ message: { content } }] }));
  }) as typeof fetch;
  const options: EvaluateOptions = {
    input: join(root, 'fixtures/applications.csv'),
    rubricPath: join(root, 'config/rubric.json'),
    catalogPath: join(root, 'config/challenges.json'),
    dataDir: dir,
    retentionDays: 1,
    mode: 'preview',
    evidenceOnly: true,
    fetchGithub: false,
    includeCvs: false,
    env: {
      LLM_BASE_URL: 'https://api.anthropic.com/v1',
      ALLOW_REMOTE_PROVIDER: 'yes',
      LLM_MODEL: 'claude-opus-5-5',
      LLM_API_KEY: 'test-key-not-real',
      LLM_TEMPERATURE: '',
      LLM_JSON_MODE: 'false',
      LLM_MAX_TOKENS: '16000',
    },
    transport,
    log: () => undefined,
  };
  try {
    const preview = await evaluate(options);
    const run = await evaluate({ ...options, mode: 'live', approvePreview: preview.previewHash });
    assert.equal(run.evaluated, 2);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(call.url, 'https://api.anthropic.com/v1/chat/completions');
      assert.equal(call.headers.Authorization, 'Bearer test-key-not-real');
      assert.ok(!('temperature' in call.body));
      assert.ok(!('response_format' in call.body));
      assert.equal(call.body.max_tokens, 16000);
      assert.equal(call.body.model, 'claude-opus-5-5');
    }
    const report = JSON.parse(
      await readFile(join(run.runDir, 'TEAM-001', 'report.json'), 'utf8'),
    ) as { mode: string; provider: string };
    assert.equal(report.mode, 'evidence-only');
    assert.equal(report.provider, 'https://api.anthropic.com');
    // A different setting changes the request, so an old preview hash no longer approves it.
    await assert.rejects(
      evaluate({
        ...options,
        mode: 'live',
        approvePreview: preview.previewHash,
        env: { ...options.env, LLM_MAX_TOKENS: '8000' },
      }),
      /Live run blocked/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
