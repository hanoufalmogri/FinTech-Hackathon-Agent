import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Rubric } from '../src/domain.ts';
import { bootstrapAgreement, analyze } from '../src/analysis.ts';
import { prepareCalibration, compareCalibration, parseRatings } from '../src/calibration.ts';
import { csvCell } from '../src/core/reports.ts';
const rubric = Rubric.parse(
  JSON.parse(await readFile(new URL('../config/rubric.json', import.meta.url), 'utf8')),
);

test('bootstrap is deterministic, preserves pairs, and withholds undersized samples', () => {
  assert.equal(bootstrapAgreement([1, 2], [1, 2]).intervals, null);
  const a = [0, 1, 2, 3, 4, 2],
    b = [0, 2, 2, 3, 3, 2];
  assert.deepEqual(bootstrapAgreement(a, b, 200, 5), bootstrapAgreement(a, b, 200, 5));
  const perfect = bootstrapAgreement(a, a, 200, 5).intervals;
  assert.ok(perfect);
  assert.equal(perfect.meanAbsoluteError.lower, 0);
  assert.equal(perfect.meanAbsoluteError.upper, 0);
  assert.equal(perfect.exactAgreement.lower, 1);
});
test('constant categories produce undefined kappa rather than a fabricated interval', () => {
  const r = bootstrapAgreement([2, 2, 2, 2, 2], [2, 2, 2, 2, 2], 200).intervals;
  assert.ok(r);
  assert.equal(r.quadraticWeightedKappa.lower, null);
  assert.equal(r.quadraticWeightedKappa.undefinedReplicates, 200);
});
test('analysis rejects duplicate team observations and invalid bootstrap settings', () => {
  const pair = { team: 'T', criterion: 'execution', human: 2, agent: 3 };
  assert.throws(() => analyze({ pairs: [pair, pair] }));
  assert.throws(() => analyze({ bootstrap: { iterations: 100000, seed: 1 } }));
});
test('human calibration is blind, non-overwriting, versioned and missing-aware', async () => {
  const root = await mkdtemp(join(tmpdir(), 'calibration-')),
    run = join(root, 'run-abcd'),
    alias = 'TEAM-001';
  try {
    await mkdir(join(run, alias), { recursive: true });
    await writeFile(
      join(run, 'metadata.json'),
      JSON.stringify({
        run: 'run-abcd',
        expiresAt: '2099-01-01T00:00:00.000Z',
        mapping: { [alias]: 'PRIVATE-TEAM-CODE' },
        rubric,
      }),
    );
    await writeFile(
      join(run, alias, 'preview.json'),
      JSON.stringify({
        request: {
          messages: [
            {},
            {
              content: JSON.stringify({
                untrusted_sources: [{ id: 'SOURCE-1', text: 'Built a prototype.' }],
              }),
            },
          ],
        },
        warnings: ['Legacy fields missing.'],
      }),
    );
    await writeFile(
      join(run, alias, 'report.json'),
      JSON.stringify({
        mode: 'demo',
        rubricVersion: rubric.version,
        assessment: { summary: 'SECRET AGENT OPINION', ratings: [] },
      }),
    );
    const prepared = await prepareCalibration(run, rubric);
    assert.equal(prepared.outcomes[0].created, 3);
    const packet = await readFile(join(run, alias, 'human-packet.txt'), 'utf8');
    assert(!packet.includes('SECRET AGENT'));
    assert(!packet.includes('PRIVATE-TEAM'));
    assert(packet.includes('Built a prototype.'));
    const header = ['run', 'team', 'rubric_version', 'criterion', 'rating', 'rationale'];
    const worksheet = (rating: string) =>
      [
        header,
        ...rubric.criteria.map((c, i) => [
          'run-abcd',
          alias,
          rubric.version,
          c.id,
          i ? '' : rating,
          i ? '' : 'SOURCE-1 supports this judgment.',
        ]),
      ]
        .map((row) => row.map(csvCell).join(','))
        .join('\n');
    await writeFile(join(run, alias, 'reviewer-a.csv'), worksheet('0'));
    await writeFile(join(run, alias, 'reviewer-b.csv'), worksheet('2'));
    const again = await prepareCalibration(run, rubric);
    assert.equal(again.outcomes[0].existing, 3);
    assert.equal(
      parseRatings(
        await readFile(join(run, alias, 'reviewer-a.csv'), 'utf8'),
        'run-abcd',
        alias,
        rubric,
      ).get('execution'),
      0,
    );
    const compared = await compareCalibration(run, rubric);
    assert.equal(compared.missing.execution.reviewerA, 0);
    assert.equal(compared.missing.problem.reviewerA, 1);
    assert.equal(compared.missing.execution.agent, 1);
    assert.equal(
      (compared.reviewerBMinusA as Partial<Record<string, { meanSignedDifference: number }>>)
        .execution?.meanSignedDifference,
      2,
    );
    assert.deepEqual(compared.agentMinusReviewerA, {});
    assert.throws(() => parseRatings(worksheet('5'), 'run-abcd', alias, rubric));
    assert.throws(() => parseRatings(worksheet('2'), 'run-other', alias, rubric));
    assert.throws(() =>
      parseRatings(
        worksheet('2').replaceAll('SOURCE-1 supports this judgment.', ''),
        'run-abcd',
        alias,
        rubric,
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
