import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveValidationRetries, type ChatRequest } from '../src/core/model.ts';
import { evaluate, type EvaluateOptions } from '../src/pipeline.ts';
import { LOOPBACK, root, syntheticReply, testApprovedRubric, writeRubric } from './helpers.ts';

test('LLM_VALIDATION_RETRIES: default 1, integer 0–3', () => {
  assert.equal(resolveValidationRetries({}), 1);
  assert.equal(resolveValidationRetries({ LLM_VALIDATION_RETRIES: '' }), 1);
  for (const ok of ['0', '1', '2', '3']) {
    assert.equal(resolveValidationRetries({ LLM_VALIDATION_RETRIES: ok }), Number(ok));
  }
  for (const bad of ['4', '-1', '1.5', 'twice']) {
    assert.throws(
      () => resolveValidationRetries({ LLM_VALIDATION_RETRIES: bad }),
      /LLM_VALIDATION_RETRIES/,
      bad,
    );
  }
});

type Plan = (call: number) => 'valid' | 'invalid' | 'http500';

/**
 * Mocked model for TEAM-001 (the budgeting idea) that follows `plan` call by call. An
 * "invalid" reply quotes text that is not in the source, so it fails validation
 * (report_invalid). TEAM-002 always gets a valid reply.
 */
function transport(plan: Plan): { fetch: typeof fetch; team1Calls: () => number } {
  let calls = 0;
  const fetchMock = ((_url: string, init?: RequestInit) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as ChatRequest;
    const reply = syntheticReply(body, () => 2) as { evidence: { quote: string }[] };
    if (body.messages[1]?.content.includes('الميزانية')) {
      calls++;
      const step = plan(calls);
      if (step === 'http500') return Promise.resolve(new Response('', { status: 500 }));
      if (step === 'invalid') {
        reply.evidence = reply.evidence.map((e) => ({
          ...e,
          quote: 'Never written by this team.',
        }));
      }
    }
    return Promise.resolve(
      Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
    );
  }) as typeof fetch;
  return { fetch: fetchMock, team1Calls: () => calls };
}

async function run(
  plan: Plan,
  retries: string | undefined,
): Promise<{
  summary: Awaited<ReturnType<typeof evaluate>>;
  calls: number;
  folder: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'dal-retry-'));
  const mock = transport(plan);
  const options: EvaluateOptions = {
    input: join(root, 'fixtures/applications.csv'),
    rubricPath: await writeRubric(dir, testApprovedRubric),
    catalogPath: join(root, 'config/challenges.json'),
    dataDir: dir,
    retentionDays: 1,
    mode: 'preview',
    evidenceOnly: false,
    fetchGithub: false,
    includeCvs: false,
    env: { LLM_BASE_URL: LOOPBACK, LLM_MODEL: 'mock-model', LLM_VALIDATION_RETRIES: retries },
    transport: mock.fetch,
    log: () => undefined,
  };
  const preview = await evaluate(options);
  const summary = await evaluate({ ...options, mode: 'live', approvePreview: preview.previewHash });
  return {
    summary,
    calls: mock.team1Calls(),
    folder: join(summary.runDir, 'TEAM-001'),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
}

test('first try valid: one call, attempts 1 recorded in report.json', async () => {
  const r = await run(() => 'valid', undefined);
  try {
    assert.equal(r.calls, 1);
    assert.equal((await readJson(join(r.folder, 'report.json'))).attempts, 1);
  } finally {
    await r.cleanup();
  }
});

test('invalid then valid with the default (1 retry): saved, attempts 2', async () => {
  const r = await run((call) => (call === 1 ? 'invalid' : 'valid'), undefined);
  try {
    assert.deepEqual([r.summary.evaluated, r.summary.failed], [2, 0]);
    assert.equal(r.calls, 2);
    const report = await readJson(join(r.folder, 'report.json'));
    assert.equal(report.attempts, 2);
    assert.equal(report.mode, 'scored');
    assert.ok(!(await readdir(r.folder)).includes('error.json'));
  } finally {
    await r.cleanup();
  }
});

test('always invalid: gives up after 1 + LLM_VALIDATION_RETRIES calls', async () => {
  const r = await run(() => 'invalid', '2');
  try {
    assert.deepEqual([r.summary.evaluated, r.summary.failed], [1, 1]);
    assert.equal(r.calls, 3);
    const error = await readJson(join(r.folder, 'error.json'));
    assert.equal(error.reason, 'report_invalid');
    assert.equal(error.attempts, 3);
  } finally {
    await r.cleanup();
  }
});

test('LLM_VALIDATION_RETRIES=0: no retry', async () => {
  const r = await run((call) => (call === 1 ? 'invalid' : 'valid'), '0');
  try {
    assert.equal(r.calls, 1);
    assert.equal((await readJson(join(r.folder, 'error.json'))).attempts, 1);
  } finally {
    await r.cleanup();
  }
});

test('provider errors are not retried: fail once, then --resume as before', async () => {
  const r = await run(() => 'http500', '3');
  try {
    assert.equal(r.calls, 1);
    const error = await readJson(join(r.folder, 'error.json'));
    assert.equal(error.reason, 'provider_http_error');
    assert.equal(error.attempts, 1);
  } finally {
    await r.cleanup();
  }
});
