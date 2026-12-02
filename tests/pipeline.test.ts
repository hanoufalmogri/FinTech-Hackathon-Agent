import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { benchmarkTemplate, runBenchmark } from '../src/benchmark.ts';
import { compareCalibration, prepareCalibration } from '../src/calibration.ts';
import { csvTable } from '../src/core/reports.ts';
import { evaluate, type EvaluateOptions } from '../src/pipeline.ts';
import {
  draftRubric,
  LOOPBACK,
  mockTransport,
  root,
  testApprovedRubric,
  writeRubric,
} from './helpers.ts';

function options(dir: string, rubricPath: string, transport: typeof fetch): EvaluateOptions {
  return {
    input: join(root, 'fixtures/applications.csv'),
    rubricPath,
    catalogPath: join(root, 'config/challenges.json'),
    dataDir: dir,
    retentionDays: 1,
    mode: 'preview',
    evidenceOnly: false,
    fetchGithub: false,
    includeCvs: false,
    env: { LLM_BASE_URL: LOOPBACK, LLM_MODEL: 'mock-model' },
    transport,
    log: () => undefined,
  };
}

test('calibration and benchmark tools run end to end on the synthetic fixture', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-e2e-'));
  try {
    const rubricPath = await writeRubric(dir, testApprovedRubric);
    const transport = mockTransport((text) => (text.length % 4) + 1);
    const preview = await evaluate(options(dir, rubricPath, transport.fetch));
    assert.equal(transport.bodies.length, 0, 'preview must not call the model');
    const run = await evaluate({
      ...options(dir, rubricPath, transport.fetch),
      mode: 'live',
      approvePreview: preview.previewHash,
    });
    assert.equal(run.evaluated, 2);
    assert.equal(transport.bodies.length, 2);

    const calibration = await prepareCalibration(run.runDir, testApprovedRubric);
    assert.equal(calibration.outcomes.length, 2);
    for (const alias of ['TEAM-001', 'TEAM-002']) {
      const sheet = (rating: string): string =>
        csvTable([
          ['run', 'team', 'rubric_version', 'criterion', 'rating', 'rationale'],
          ...testApprovedRubric.criteria.map((c) => [
            run.runDir.split('/').pop(),
            alias,
            testApprovedRubric.version,
            c.id,
            rating,
            'SOURCE-1 supports this.',
          ]),
        ]);
      await writeFile(join(run.runDir, alias, 'reviewer-a.csv'), sheet('2'));
      await writeFile(join(run.runDir, alias, 'reviewer-b.csv'), sheet('3'));
      const packet = await readFile(join(run.runDir, alias, 'human-packet.txt'), 'utf8');
      assert.ok(!/Noura|نورة|Layan|ليان|FH-T00|Synthetic mocked/u.test(packet));
    }
    const compared = await compareCalibration(run.runDir, testApprovedRubric);
    assert.equal(Object.keys(compared.agentMinusReviewerA as object).length, 5);

    const template = await benchmarkTemplate(run.runDir);
    const file = join(dir, 'benchmark.json');
    await writeFile(
      file,
      JSON.stringify({
        ...template,
        cases: template.cases.map((c) => ({
          ...c,
          expectedFit: 'aligned',
          ratings: { execution: 2 },
          referenceRationale: 'Synthetic harness label, not human judgment.',
        })),
      }),
    );
    const result = await runBenchmark(file, 'calibration');
    assert.equal(result.validCases, 2);
    assert.equal(result.failedCases, 0); // flagged teams are not benchmark cases
    assert.equal(result.fitAgreement, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('every report records its duration; draft rubric runs stay evidence-only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-time-'));
  try {
    const rubricPath = await writeRubric(dir, draftRubric);
    const transport = mockTransport();
    const preview = await evaluate(options(dir, rubricPath, transport.fetch));
    const run = await evaluate({
      ...options(dir, rubricPath, transport.fetch),
      mode: 'live',
      approvePreview: preview.previewHash,
    });
    assert.equal(run.evidenceOnly, true);
    const report = JSON.parse(
      await readFile(join(run.runDir, 'TEAM-001', 'report.json'), 'utf8'),
    ) as {
      durationMs: number;
      score: unknown;
      mode: string;
    };
    assert.ok(Number.isInteger(report.durationMs) && report.durationMs >= 0);
    assert.equal(report.mode, 'evidence-only');
    assert.equal(report.score, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
