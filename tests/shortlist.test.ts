import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoredReportType } from '../src/report.ts';
import {
  bandFor,
  rankTeams,
  runShortlist,
  ShortlistConfig,
  shortlist,
  type ShortlistConfigType,
} from '../src/shortlist.ts';
import {
  overlap,
  repeatRunChanges,
  topSet,
  weightSensitivity,
} from '../src/shortlist-validation.ts';
import { evaluate, type EvaluateOptions } from '../src/pipeline.ts';
import {
  draftRubric,
  fixtureCsv,
  LOOPBACK,
  mockTransport,
  root,
  testApprovedRubric,
  writeRubric,
} from './helpers.ts';

const CRITERIA = testApprovedRubric.criteria.map((c) => c.id);

function report(
  alias: string,
  ratings: number[],
  extra: Partial<StoredReportType> = {},
): StoredReportType {
  const criterionScores = CRITERIA.map((criterion, i) => ({
    criterion,
    rating: ratings[i] ?? 0,
    weight: 20,
    points: 5 * (ratings[i] ?? 0),
  }));
  return {
    run: 'run-test',
    team: alias,
    mode: 'scored',
    score: criterionScores.reduce((s, c) => s + c.points, 0),
    criterionScores,
    assessment: { summary: 'S', evidence: [], ratings: [], unknowns: [], questions: [] },
    assessableCriteria: 5,
    criterionCount: 5,
    sourceCount: 1,
    track: 1,
    primaryChallenge: '1.1',
    language: 'en',
    warnings: [],
    humanReviewRequired: true,
    model: 'm',
    provider: null,
    inputHash: `hash-${alias}`,
    rubricVersion: 'test-approved',
    catalogVersion: 'c',
    promptVersion: 'p',
    maskVersion: 'mask-v2',
    generatedAt: '2026-12-27T00:00:00Z',
    tokens: null,
    durationMs: 1,
    ...extra,
  };
}

function config(over: Partial<ShortlistConfigType> = {}): ShortlistConfigType {
  return ShortlistConfig.parse({
    version: 'test',
    target: 3,
    bands: { clearlyIn: 2, borderline: 2 },
    tieBreakOrder: [],
    quotas: { tracks: {}, challenges: {} },
    ...over,
  });
}

test('shipped shortlist config: agreed tie-break order, bands and quotas unset', async () => {
  const shipped = ShortlistConfig.parse(
    JSON.parse(await readFile(join(root, 'config/shortlist.json'), 'utf8')),
  );
  assert.equal(shipped.target, 200);
  assert.deepEqual(shipped.bands, { clearlyIn: null, borderline: null });
  assert.deepEqual(shipped.quotas, { tracks: {}, challenges: {} });
  assert.deepEqual(shipped.tieBreakOrder, [
    'problem',
    'feasibility',
    'data_ai',
    'execution',
    'coverage',
  ]);
  assert.throws(() => rankTeams([report('TEAM-001', [4, 4, 4, 4, 4])], shipped), /Set bands/);
});

test('tie rule: score, then tieBreakOrder criteria, else a shared rank flagged for people', () => {
  // Equal totals (50). TEAM-B has more execution points; TEAM-C and TEAM-D are identical.
  const teams = [
    report('TEAM-A', [2, 2, 2, 2, 2]),
    report('TEAM-B', [4, 2, 2, 1, 1]),
    report('TEAM-C', [2, 3, 1, 2, 2]),
    report('TEAM-D', [2, 3, 1, 2, 2]),
    report('TEAM-E', [4, 4, 4, 4, 4]),
  ];
  const { ranked } = rankTeams(teams, config({ tieBreakOrder: ['execution', 'problem'] }));
  const rankOf = (alias: string): number | undefined => ranked.find((t) => t.alias === alias)?.rank;
  assert.equal(rankOf('TEAM-E'), 1);
  assert.equal(rankOf('TEAM-B'), 2);
  assert.equal(rankOf('TEAM-C'), 3);
  assert.equal(rankOf('TEAM-D'), 3);
  assert.equal(rankOf('TEAM-A'), 5);
  assert.deepEqual(
    ranked
      .filter((t) => t.unresolvedTie)
      .map((t) => t.alias)
      .sort(),
    ['TEAM-C', 'TEAM-D'],
  );
});

test('tie rule never uses alias, registration order or answer language', () => {
  const base = [
    report('TEAM-001', [3, 3, 3, 3, 3], { language: 'ar' }),
    report('TEAM-002', [3, 3, 3, 3, 3], { language: 'en' }),
  ];
  const swapped = [
    report('TEAM-002', [3, 3, 3, 3, 3], { language: 'ar' }),
    report('TEAM-001', [3, 3, 3, 3, 3], { language: 'en' }),
  ].reverse();
  for (const input of [base, swapped, [...base].reverse()]) {
    const { ranked } = rankTeams(input, config());
    assert.deepEqual(
      ranked.map((t) => [t.rank, t.unresolvedTie]),
      [
        [1, true],
        [1, true],
      ],
    );
  }
});

test('bands: clearly in, borderline around the target place, clearly out', () => {
  const c = config({ target: 3, bands: { clearlyIn: 2, borderline: 2 } });
  assert.deepEqual(
    [1, 2, 3, 4, 5, 9].map((rank) => bandFor(rank, c)),
    ['clearly_in', 'clearly_in', 'borderline', 'borderline', 'clearly_out', 'clearly_out'],
  );
  assert.throws(
    () => rankTeams([], config({ target: 5, bands: { clearlyIn: 2, borderline: 2 } })),
    /borderline band must contain/,
  );
  const real = config({ target: 200, bands: { clearlyIn: 170, borderline: 60 } });
  assert.equal(bandFor(200, real), 'borderline');
  assert.equal(bandFor(231, real), 'clearly_out');
});

test('quotas: maximums skip, minimums swap in, every change is explained', () => {
  const teams = [
    report('TEAM-A', [4, 4, 4, 4, 4], { track: 1, primaryChallenge: '1.1', inputHash: 'a' }),
    report('TEAM-B', [4, 4, 4, 4, 3], { track: 1, primaryChallenge: '1.2', inputHash: 'b' }),
    report('TEAM-C', [3, 3, 3, 3, 3], { track: 2, primaryChallenge: '2.1', inputHash: 'c' }),
    report('TEAM-D', [2, 2, 2, 2, 2], { track: 2, primaryChallenge: '2.2', inputHash: 'd' }),
    report('TEAM-E', [1, 1, 1, 1, 1], { track: 3, primaryChallenge: '3.1', inputHash: 'e' }),
  ];
  const quotas = {
    tracks: { '1': { min: null, max: 1 } },
    challenges: { '3.1': { min: 1, max: null } },
  };
  const { ranked } = rankTeams(teams, config({ target: 3, quotas }));
  const proposed = ranked
    .filter((t) => t.proposed)
    .map((t) => t.alias)
    .sort();
  assert.deepEqual(proposed, ['TEAM-A', 'TEAM-C', 'TEAM-E']);
  const note = (alias: string): string => ranked.find((t) => t.alias === alias)?.quotaNote ?? '';
  assert.match(note('TEAM-B'), /track 1 maximum/);
  assert.match(note('TEAM-E'), /minimum/);
  assert.match(note('TEAM-D'), /removed to meet/);
  // A minimum that cannot be met is reported, never silently dropped.
  const impossible = { tracks: {}, challenges: { '9.9': { min: 1, max: null } } };
  const lonely = [
    ...teams,
    report('TEAM-F', [0, 0, 0, 0, 1], { primaryChallenge: '9.9', inputHash: 'f' }),
  ];
  const tooMany = { tracks: {}, challenges: { '9.9': { min: 2, max: null } } };
  assert.deepEqual(rankTeams(lonely, config({ target: 3, quotas: impossible })).unmetQuotas, []);
  assert.deepEqual(rankTeams(lonely, config({ target: 3, quotas: tooMany })).unmetQuotas, [
    'challenge 9.9 minimum 2 not met',
  ]);
  // Default: no quota, pure rank order.
  const plain = rankTeams(teams, config({ target: 3 })).ranked.filter((t) => t.proposed);
  assert.deepEqual(
    plain.map((t) => t.alias),
    ['TEAM-A', 'TEAM-B', 'TEAM-C'],
  );
});

test('unscorable teams are never ranked or silently cut; they go to human review', () => {
  const unscorable = report('TEAM-X', [3, 3, 3, 3, 3], { score: null, criterionScores: null });
  const result = shortlist(
    [report('TEAM-A', [3, 3, 3, 3, 3]), unscorable],
    [{ alias: 'TEAM-Y', reason: 'incomplete_team: 2 of 3 members registered' }],
    config(),
  );
  assert.deepEqual(
    result.ranked.map((t) => t.alias),
    ['TEAM-A'],
  );
  assert.deepEqual(
    result.needsHumanReview.map((r) => r.alias),
    ['TEAM-Y', 'TEAM-X'],
  );
});

test('spread report covers tracks, challenges and answer language', () => {
  const result = shortlist(
    [
      report('TEAM-A', [4, 4, 4, 4, 4], { language: 'ar', track: 1, primaryChallenge: '1.1' }),
      report('TEAM-B', [3, 3, 3, 3, 3], { language: 'en', track: 2, primaryChallenge: '2.1' }),
      report('TEAM-C', [2, 2, 2, 2, 2], { language: 'mixed', track: 2, primaryChallenge: '2.1' }),
    ],
    [],
    config({ target: 3, bands: { clearlyIn: 2, borderline: 1 } }),
  );
  assert.deepEqual(result.spread.proposed, {
    tracks: { '1': 1, '2': 2 },
    challenges: { '1.1': 1, '2.1': 2 },
    languages: { ar: 1, en: 1, mixed: 1 },
  });
});

// ---------------------------------------------------------------------------------------
// End to end on the synthetic fixture with the mocked transport
// ---------------------------------------------------------------------------------------

async function liveRun(
  dir: string,
  csvPath: string,
  rubricPath: string,
  transport: typeof fetch,
): Promise<Awaited<ReturnType<typeof evaluate>>> {
  const base: EvaluateOptions = {
    input: csvPath,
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
  const preview = await evaluate(base);
  return evaluate({ ...base, mode: 'live', approvePreview: preview.previewHash });
}

test('shortlist refuses to run while the rubric is unapproved', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-sl-'));
  try {
    const rubricPath = await writeRubric(dir, draftRubric);
    const run = await liveRun(
      dir,
      join(root, 'fixtures/applications.csv'),
      rubricPath,
      mockTransport().fetch,
    );
    await assert.rejects(runShortlist(run.runDir, config()), /rubric is not approved/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('incomplete teams and missing required answers stay out of the ranking', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-sl-'));
  try {
    const rubricPath = await writeRubric(dir, testApprovedRubric);
    const run = await liveRun(
      dir,
      join(root, 'fixtures/applications.csv'),
      rubricPath,
      mockTransport().fetch,
    );
    assert.equal(run.evaluated, 2);
    const { folder, result } = await runShortlist(
      run.runDir,
      config({ target: 1, bands: { clearlyIn: 0, borderline: 2 } }),
    );
    assert.deepEqual(result.ranked.map((t) => t.alias).sort(), ['TEAM-001', 'TEAM-002']);
    const review = result.needsHumanReview.map((r) => `${r.alias} ${r.reason}`);
    assert.ok(review.some((r) => r.startsWith('TEAM-003 incomplete_team')));
    assert.ok(review.some((r) => r.startsWith('TEAM-004 incomplete_team')));
    assert.ok(review.some((r) => r.startsWith('TEAM-005 conflicting_team_fields')));
    assert.ok(review.some((r) => r.includes('TEAM-006 missing_required_answer')));
    const decisions = await readFile(join(folder, 'decisions.csv'), 'utf8');
    assert.match(decisions.split('\r\n')[0] ?? '', /organiser_decision","organiser_reason"$/u);
    const records = JSON.parse(await readFile(join(folder, 'decision-records.json'), 'utf8')) as {
      plainLanguageSummary: string;
      versions: Record<string, string>;
      quotesReliedOn: unknown[];
    }[];
    assert.ok(records[0]?.plainLanguageSummary.includes('final decision was made by organisers'));
    assert.equal(records[0]?.versions.model, 'mock-model');
    assert.ok((records[0]?.quotesReliedOn.length ?? 0) > 0);
    assert.ok(!/Noura|نورة|FH-T00/u.test(decisions + JSON.stringify(records)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('empty optional fields add no source, no flag, and do not change the score', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-sl-'));
  try {
    const rubricPath = await writeRubric(dir, testApprovedRubric);
    const { writeFile } = await import('node:fs/promises');
    // Same team with every optional answer emptied (challenge_2, worked_together_details,
    // profile_urls, team_file). Rating depends only on the required idea text.
    const emptied = fixtureCsv
      .replaceAll(',1.1,1.2,', ',1.1,,')
      .replaceAll('عملنا معا في هاكاثون الدرعية ٢٠٢٥. تواصلوا مع سارة على ٠٥٥٠١٠٠٠٠٣', '')
      .replace(/,pitch-deck\.pdf,/gu, ',,')
      .replace(/"https:\/\/www\.linkedin[^"]*"/u, '')
      .replace(/,linkedin\.com\/in\/omar-harbi-zx,/u, ',,');
    const emptiedPath = join(dir, 'emptied.csv');
    await writeFile(emptiedPath, emptied);
    const rate = (text: string): number => (text.length % 3) + 1;
    const a = await liveRun(
      join(dir, 'a'),
      join(root, 'fixtures/applications.csv'),
      rubricPath,
      mockTransport(rate).fetch,
    );
    const b = await liveRun(join(dir, 'b'), emptiedPath, rubricPath, mockTransport(rate).fetch);
    const load = async (
      runDir: string,
    ): Promise<{ score: number | null; sourceCount: number; warnings: string[] }> =>
      JSON.parse(await readFile(join(runDir, 'TEAM-001', 'report.json'), 'utf8')) as {
        score: number | null;
        sourceCount: number;
        warnings: string[];
      };
    const [full, empty] = [await load(a.runDir), await load(b.runDir)];
    assert.equal(
      b.needsHumanReview.some((r) => r.alias === 'TEAM-001'),
      false,
    );
    assert.equal(empty.sourceCount, full.sourceCount - 2); // worked_together_details, challenge_2
    assert.ok(full.score !== null);
    assert.equal(empty.score, full.score);
    assert.deepEqual(empty.warnings, full.warnings);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resuming an interrupted batch retries only the failed team', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-resume-'));
  try {
    const rubricPath = await writeRubric(dir, testApprovedRubric);
    const flaky = mockTransport(
      () => 2,
      (call) => call === 2,
    );
    const first = await liveRun(
      dir,
      join(root, 'fixtures/applications.csv'),
      rubricPath,
      flaky.fetch,
    );
    assert.deepEqual([first.evaluated, first.failed], [1, 1]);
    const healthy = mockTransport();
    const resumed = await evaluate({
      input: join(root, 'fixtures/applications.csv'),
      rubricPath,
      catalogPath: join(root, 'config/challenges.json'),
      dataDir: dir,
      retentionDays: 1,
      mode: 'live',
      approvePreview: first.previewHash,
      resume: first.runDir,
      evidenceOnly: false,
      fetchGithub: false,
      includeCvs: false,
      env: { LLM_BASE_URL: LOOPBACK, LLM_MODEL: 'mock-model' },
      transport: healthy.fetch,
      log: () => undefined,
    });
    assert.equal(resumed.runDir, first.runDir);
    assert.deepEqual([resumed.evaluated, resumed.resumedSkipped, resumed.failed], [1, 1, 0]);
    assert.equal(healthy.bodies.length, 1);
    await assert.rejects(
      evaluate({
        input: join(root, 'fixtures/applications.csv'),
        rubricPath: join(root, 'config/rubric.json'),
        catalogPath: join(root, 'config/challenges.json'),
        dataDir: dir,
        retentionDays: 1,
        mode: 'demo',
        resume: first.runDir,
        evidenceOnly: false,
        fetchGithub: false,
        includeCvs: false,
        env: {},
        log: () => undefined,
      }),
      /changed since this run/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------
// Shortlist validation helpers
// ---------------------------------------------------------------------------------------

function scored(key: string, ratings: number[]): Parameters<typeof topSet>[0][number] {
  const r = Object.fromEntries(CRITERIA.map((c, i) => [c, ratings[i] ?? 0]));
  const points = Object.fromEntries(CRITERIA.map((c, i) => [c, 5 * (ratings[i] ?? 0)]));
  return {
    key,
    alias: key,
    score: Object.values(points).reduce((a, b) => a + b, 0),
    points,
    ratings: r,
  };
}

test('shortlist validation: overlap, weight sensitivity near the cut, repeat-run changes', () => {
  assert.deepEqual(overlap(new Set(['A', 'B', 'C']), new Set(['B', 'C', 'D'])), {
    shared: 2,
    toolOnly: 1,
    organiserOnly: 1,
    overlapShare: 2 / 3,
  });
  const teams = [
    scored('A', [4, 4, 4, 4, 4]),
    scored('B', [4, 0, 4, 0, 2]),
    scored('C', [0, 4, 0, 4, 2]),
    scored('D', [1, 1, 1, 1, 1]),
  ];
  const fixed = weightSensitivity(
    teams,
    2,
    Object.fromEntries(CRITERIA.map((c) => [c, { min: 20, max: 20 }])),
    50,
    7,
  );
  assert.deepEqual(fixed.teamsThatChangeSide, []);
  const varied = weightSensitivity(
    teams,
    2,
    Object.fromEntries(CRITERIA.map((c) => [c, { min: 5, max: 40 }])),
    200,
    7,
  );
  assert.ok(varied.teamsThatChangeSide.includes('B') || varied.teamsThatChangeSide.includes('C'));
  assert.ok(!varied.teamsThatChangeSide.includes('A'));
  const rerun = [
    scored('A', [4, 4, 4, 4, 4]),
    scored('B', [0, 0, 0, 0, 0]),
    scored('C', [4, 4, 4, 4, 3]),
    scored('D', [1, 1, 1, 1, 1]),
  ];
  const repeat = repeatRunChanges([teams, rerun], 2, []);
  // B and C tie at the cut in the first run, so both count as in; only B falls out.
  assert.deepEqual(repeat.teamsThatChangeSide, ['B']);
});
