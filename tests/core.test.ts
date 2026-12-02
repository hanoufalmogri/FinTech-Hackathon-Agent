import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agreement, analyze } from '../src/analysis.ts';
import { Rubric, validateReport } from '../src/domain.ts';
import { importCsv, maskingIdentities } from '../src/core/import.ts';
import { invoke, type InvokeOptions } from '../src/core/model.ts';
import { assertPrivate, mask, sanitizeSources } from '../src/core/privacy.ts';
import {
  csvCell,
  load,
  privateDir,
  prune,
  removeTeam,
  safeDataDir,
  save,
} from '../src/core/reports.ts';
import { requestBody } from '../src/prompt.ts';
import { score } from '../src/scoring.ts';
import { draftRubric as rubric, fixtureCsv as csv, LOOPBACK } from './helpers.ts';

function options(transport: typeof fetch, model = 'mock'): InvokeOptions {
  return {
    baseUrl: LOOPBACK,
    allowRemote: false,
    apiKey: '',
    timeoutMs: 1000,
    baseline: requestBody([], rubric, true, model),
    transport,
  };
}

test('internal export groups members and preserves role evidence', () => {
  const { teams } = importCsv(`\ufeff${csv}`);
  assert.equal(teams.length, 6);
  assert.equal(teams[0]?.members.length, 3);
  assert.ok(teams[0]?.sources.some((s) => s.field === 'best_project'));
  assert.ok(teams[0]?.sources.some((s) => s.field === 'responsibility'));
});

test('incomplete, duplicated and conflicting imports fail', () => {
  assert.throws(
    () => importCsv(csv.replace('omar.harbi@example.test', 'noura.alotaibi@example.test')),
    /appears twice/,
  );
  const { teams } = importCsv(csv);
  const reasons = (alias: string): string[] =>
    teams.find((t) => t.alias === alias)?.review.map((r) => r.reason) ?? [];
  assert.deepEqual(reasons('TEAM-003'), ['incomplete_team']);
  assert.deepEqual(reasons('TEAM-004'), ['incomplete_team']);
  assert.deepEqual(reasons('TEAM-005'), ['conflicting_team_fields']);
  assert.equal(teams.find((t) => t.alias === 'TEAM-005')?.sources.length, 0);
  // Column order is no longer enforced, but a missing required column still fails.
  assert.throws(
    () => importCsv(csv.replace('team_idea,prototype_plan', 'team_idea,prototype_plan_old')),
    /missing required columns: prototype_plan/,
  );
});

test('Barq sharing export is not silently accepted', () => {
  assert.throws(() => importCsv(csv.replace(',mobile,', ',unused,')), /Export for Barq/);
});

test('mask known English Arabic names and contact variants', () => {
  const original =
    'ليان مثال / Layan Example / layan@example.test / +٩٦٦ ٥٠٠ ٠٠٠ ٠٠١ ' +
    'https://github.com/layan @layan';
  const ids = ['ليان مثال', 'Layan Example', 'layan'];
  const result = mask(original, ids);
  assert.ok(!result.includes('ليان'));
  assert.ok(!result.includes('Example'));
  assert.ok(!result.includes('@'));
  assert.ok(!result.includes('github'));
  assertPrivate(result, ids);
});

test('privacy gate checks serialized nested fields and blocks unmasked contact', () => {
  assert.throws(() => {
    assertPrivate(JSON.stringify({ nested: { quote: 'Contact Jane Example' } }), ['Jane Example']);
  });
  assert.throws(() => {
    assertPrivate('{"x":"new@example.com"}', []);
  });
  assert.throws(() => {
    assertPrivate('Call +٩٦٦٥٠٠٠٠٠٠٠١', []);
  });
});

test('identity labels in extracted CVs removed even without supplied name', () => {
  assert.equal(
    mask('Name: Unknown Person\nBuilt a calculator.', []),
    '[CONTACT LINE REMOVED]\nBuilt a calculator.',
  );
});

test('CSV sensitive columns never become model sources', () => {
  const result = importCsv(csv);
  const serialized = JSON.stringify(
    result.teams.map((t) => sanitizeSources(t.sources, maskingIdentities(t, result))),
  );
  for (const secret of [
    'noura.alotaibi@example',
    'Noura',
    'نورة',
    'Alotaibi',
    'الدرعية',
    'Zephyrine',
    'Qamar',
    'الافق',
    'Quokka',
    'الصقور',
    '550100002',
    'linkedin',
  ]) {
    assert.ok(!serialized.includes(secret), secret);
  }
  // Never-used columns carry "zeta" sentinels in the fixture; none may appear.
  assert.ok(!/zeta|Zetaology|submitted|pitch-deck/iu.test(serialized));
});

test('fabricated quote, duplicate criteria and unsupported ratings rejected', () => {
  const sources = [
    {
      id: 'SOURCE-1',
      member: null,
      field: 'idea',
      kind: 'application' as const,
      text: 'Built an API and tested it.',
    },
  ];
  const raw = {
    summary: 'A claim.',
    evidence: [{ id: 'E1', source: 'SOURCE-1', quote: 'This never happened', interpretation: 'C' }],
    ratings: [],
    unknowns: [],
    questions: [],
  };
  assert.throws(() => validateReport(raw, sources, rubric, true));
  raw.evidence[0] = { ...raw.evidence[0], quote: 'Built an API' };
  assert.equal(validateReport(raw, sources, rubric, true).evidence.length, 1);
});

test('pending rubric never emits a score and approved weights validated', () => {
  const report = { summary: 'Example', evidence: [], ratings: [], unknowns: [], questions: [] };
  assert.equal(score(report, rubric), null);
  assert.throws(() => Rubric.parse({ ...rubric, approved: true }));
  const approved = Rubric.parse({
    ...rubric,
    approved: true,
    criteria: rubric.criteria.map((c) => ({ ...c, weight: 20 })),
  });
  const rated = {
    ...report,
    ratings: approved.criteria.map((c) => ({
      criterion: c.id,
      rating: 3,
      reason: 'Evidence',
      evidenceIds: ['E1'],
    })),
  };
  assert.equal(score(rated, approved), 75);
  const oneMissing = rated.ratings.map((r, i) => ({ ...r, rating: i ? 3 : null }));
  assert.equal(score({ ...rated, ratings: oneMissing }, approved), null);
});

test('model receives one masked request, no tools, and returns valid evidence', async () => {
  const imported = importCsv(csv);
  const team = imported.teams[0];
  assert.ok(team);
  const identities = maskingIdentities(team, imported);
  const sources = sanitizeSources(team.sources, identities);
  const body = requestBody(sources, rubric, true, 'mock');
  let calls = 0;
  const transport = ((_url: string, init?: RequestInit) => {
    calls++;
    const outbound = typeof init?.body === 'string' ? init.body : '';
    assert.ok(!outbound.includes('Noura Mohammed'));
    assert.ok(!outbound.includes('noura.alotaibi@example.test'));
    assert.ok(!('tools' in (JSON.parse(outbound) as object)));
    const first = sources[0];
    assert.ok(first);
    const content = JSON.stringify({
      summary: 'Self-reported work.',
      evidence: [
        { id: 'E1', source: first.id, quote: first.text.slice(0, 50), interpretation: 'C' },
      ],
      ratings: [],
      unknowns: [],
      questions: [],
    });
    return Promise.resolve(Response.json({ choices: [{ message: { content } }] }));
  }) as typeof fetch;
  const result = await invoke(body, identities, options(transport));
  assert.equal(calls, 1);
  validateReport(result.raw, sources, rubric, true);
});

test('privacy failure happens before any network call', async () => {
  let calls = 0;
  const body = requestBody(
    [{ id: 's', member: null, field: 'cv', kind: 'cv', text: 'Jane Example built a tool.' }],
    rubric,
    true,
    'mock',
  );
  const transport = (() => {
    calls++;
    return Promise.resolve(Response.json({}));
  }) as typeof fetch;
  await assert.rejects(invoke(body, ['Jane Example'], options(transport)), /known identifier/);
  assert.equal(calls, 0);
});

test('provider failures and identifying output fail closed', async () => {
  const body = requestBody([], rubric, true, 'mock');
  const http429 = (() => Promise.resolve(new Response('', { status: 429 }))) as typeof fetch;
  await assert.rejects(invoke(body, [], options(http429)), /429/);
  const leaky = (() =>
    Promise.resolve(
      Response.json({ choices: [{ message: { content: '{"summary":"Jane Example"}' } }] }),
    )) as typeof fetch;
  await assert.rejects(invoke(body, ['Jane Example'], options(leaky)), /known identifier/);
});

test('agreement arithmetic and degenerate kappa', () => {
  const r = agreement([0, 1, 2, 3, 4], [0, 1, 2, 3, 4]);
  assert.equal(r.quadraticWeightedKappa, 1);
  assert.equal(r.meanAbsoluteError, 0);
  assert.equal(agreement([2, 2], [2, 2]).quadraticWeightedKappa, null);
  assert.equal(agreement([1, 2], [2, 3]).meanSignedDifference, 1);
});

test('sensitivity recomputes exact weighted totals; invalid scenarios rejected', () => {
  const sensitivity = {
    criteria: ['a', 'b'],
    teams: [{ team: 'T', ratings: [4, 0] }],
    scenarios: [
      { name: 'A', weights: [50, 50] },
      { name: 'B', weights: [75, 25] },
    ],
  };
  assert.deepEqual(analyze({ sensitivity }).sensitivity, [
    {
      team: 'T',
      totals: [
        { scenario: 'A', score: 50 },
        { scenario: 'B', score: 75 },
      ],
      range: 25,
    },
  ]);
  assert.throws(() =>
    analyze({ sensitivity: { ...sensitivity, scenarios: [{ name: 'bad', weights: [1, 2] }] } }),
  );
});

test('exports neutralize spreadsheet formulas and guard data path', () => {
  assert.equal(csvCell('=1+1'), '"\'=1+1"');
  assert.throws(() => safeDataDir('.'));
  assert.throws(() => safeDataDir('..'));
  assert.throws(() => safeDataDir('/Users/someone/barq-hackahon/data'));
});

test('delete removes team previews reports and mapping; expiry removes run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-agent-'));
  try {
    const run = join(dir, 'run-abcd');
    await privateDir(run);
    await privateDir(join(run, 'TEAM-001'));
    await save(join(run, 'TEAM-001', 'preview.json'), { text: 'masked' });
    await save(join(run, 'metadata.json'), {
      run: 'run-abcd',
      mapping: { 'TEAM-001': 'ORIGINAL' },
      expiresAt: '2000-01-01T00:00:00Z',
    });
    assert.equal(await removeTeam(dir, 'ORIGINAL'), 1);
    assert.deepEqual(((await load(join(run, 'metadata.json'))) as { mapping: object }).mapping, {});
    assert.equal(await prune(dir), 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
