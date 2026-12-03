import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';
import { challengeContext, validateGrounding } from '../src/challenges.ts';
import { importCsv, maskingIdentities } from '../src/core/import.ts';
import { sanitizeSources } from '../src/core/privacy.ts';
import { validateReport } from '../src/domain.ts';
import { evaluate, type EvaluateOptions } from '../src/pipeline.ts';
import { runShortlist, ShortlistConfig } from '../src/shortlist.ts';
import { catalog, fixtureCsv, LOOPBACK, mockTransport, root, shippedRubric } from './helpers.ts';

type Csv = string[][];

function table(csv: string): Csv {
  return parse(csv, { bom: true });
}

function toCsv(rows: Csv): string {
  const cell = (v: string): string => `"${v.replace(/"/g, '""')}"`;
  return `${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** Sets `column` to `value` on every row of `teamCode` (optionally one member by email). */
function edit(
  csv: string,
  teamCode: string,
  column: string,
  value: string,
  email?: string,
): string {
  const rows = table(csv);
  const header = rows[0] ?? [];
  const c = header.indexOf(column);
  const code = header.indexOf('team_code');
  const mail = header.indexOf('email');
  assert.ok(c >= 0 && code >= 0 && mail >= 0, column);
  for (const row of rows.slice(1)) {
    if (row[code] === teamCode && (email === undefined || row[mail] === email)) row[c] = value;
  }
  return toCsv(rows);
}

const team = (csv: string, alias: string): ReturnType<typeof importCsv>['teams'][number] => {
  const found = importCsv(csv).teams.find((t) => t.alias === alias);
  assert.ok(found, alias);
  return found;
};

// ---------------------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------------------

test('v4 row with empty prototype_plan: imported, not flagged, no prototype source', () => {
  const v4 = team(fixtureCsv, 'TEAM-002');
  assert.deepEqual(v4.review, []);
  assert.ok(!v4.sources.some((s) => s.field === 'prototype_plan'));
  assert.ok(v4.sources.some((s) => s.field === 'team_idea'));
});

test('older row with prototype_plan: still used as team evidence', () => {
  const older = team(fixtureCsv, 'TEAM-001');
  assert.deepEqual(older.review, []);
  const plan = older.sources.find((s) => s.field === 'prototype_plan');
  assert.ok(plan?.text.includes('نموذج أولي'));
});

test('required answers: missing team_idea is flagged; empty prototype_plan is not', () => {
  const noIdea = team(edit(fixtureCsv, 'FH-T002', 'team_idea', ''), 'TEAM-002');
  assert.deepEqual(noIdea.review, [{ reason: 'missing_required_answer', detail: 'team_idea' }]);

  const noResponsibility = team(
    edit(fixtureCsv, 'FH-T002', 'responsibility', '', 'layan.q@example.test'),
    'TEAM-002',
  );
  assert.deepEqual(noResponsibility.review, [
    { reason: 'missing_required_answer', detail: 'MEMBER-01.responsibility' },
  ]);

  // No longer required: empty prototype_plan, team_role, skills, experience answers, challenge_2.
  let relaxed = edit(fixtureCsv, 'FH-T001', 'prototype_plan', '');
  for (const column of ['team_role', 'skills', 'hackathon_experience', 'fintech_experience']) {
    relaxed = edit(relaxed, 'FH-T001', column, '');
  }
  relaxed = edit(relaxed, 'FH-T001', 'challenge_2', '');
  assert.deepEqual(team(relaxed, 'TEAM-001').review, []);
});

test('job_title is masked member evidence; arabic_nlp is now llm; empty skills allowed', () => {
  const result = importCsv(fixtureCsv);
  const v4 = result.teams.find((t) => t.alias === 'TEAM-002');
  assert.ok(v4);
  const sources = sanitizeSources(v4.sources, maskingIdentities(v4, result));
  const titles = sources.filter((s) => s.field === 'job_title').map((s) => s.text);
  assert.deepEqual(titles, ['Graduate researcher', 'Frontend developer at [REDACTED]']);
  const skills = sources.filter((s) => s.field === 'skills');
  assert.deepEqual(
    skills.map((s) => [s.member, s.text]),
    [['MEMBER-01', 'Python, scikit-learn, llm']],
  );
});

test('an older export without the job_title column still imports', () => {
  const rows = table(fixtureCsv);
  const index = rows[0]?.indexOf('job_title') ?? -1;
  assert.ok(index >= 0);
  const older = toCsv(rows.map((r) => r.filter((_, i) => i !== index)));
  const result = importCsv(older);
  assert.equal(result.teams.length, 6);
  assert.deepEqual(result.warnings, []);
  assert.ok(!result.teams.some((t) => t.sources.some((s) => s.field === 'job_title')));
});

// ---------------------------------------------------------------------------------------
// Rubric v2: feasibility judged from team_idea alone
// ---------------------------------------------------------------------------------------

test('a scored report whose feasibility cites only team_idea passes validation', () => {
  const result = importCsv(fixtureCsv);
  const v4 = result.teams.find((t) => t.alias === 'TEAM-002');
  assert.ok(v4);
  const sources = sanitizeSources(v4.sources, maskingIdentities(v4, result));
  const context = challengeContext(v4.sources, catalog);
  const idea = sources.find((s) => s.field === 'team_idea');
  assert.ok(idea);
  assert.ok(!sources.some((s) => s.field === 'prototype_plan'));
  const question = catalog.challenges.find((c) => c.code === context.primary)?.question ?? null;
  const ratings = shippedRubric.criteria.map((c) => {
    const rating = c.id === 'feasibility' ? 3 : c.id === 'problem' ? 3 : 2;
    return {
      criterion: c.id,
      rating,
      reason: 'From the idea.',
      evidenceIds: ['E1'],
      anchor: c.anchors[rating],
      support: 'The idea names one user and one function.',
      missing: [],
      contradictions: [],
    };
  });
  const raw = {
    summary: 'Synthetic.',
    evidence: [
      {
        id: 'E1',
        source: idea.id,
        quote: idea.text,
        interpretation: 'Focused idea.',
        basis: 'self_reported' as const,
      },
    ],
    ratings,
    unknowns: [],
    questions: [],
    challengeFit: {
      selectedChallenge: context.primary,
      question,
      status: 'aligned' as const,
      reason: 'Fits.',
      evidenceIds: ['E1'],
      alternativeChallenge: null,
      alternativeReason: '',
    },
  };
  const report = validateReport(raw, sources, shippedRubric, false);
  validateGrounding(report, sources, shippedRubric, context);
  const feasibility = report.ratings.find((r) => r.criterion === 'feasibility');
  assert.equal(
    feasibility?.anchor,
    shippedRubric.criteria.find((c) => c.id === 'feasibility')?.anchors[3],
  );
});

// ---------------------------------------------------------------------------------------
// End to end with the shipped v2 rubric (mocked transport)
// ---------------------------------------------------------------------------------------

test('v4 team is evaluated and the shortlist runs on rubric v2-2026-12', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-v4-'));
  try {
    const mock = mockTransport();
    const options: EvaluateOptions = {
      input: join(root, 'fixtures/applications.csv'),
      rubricPath: join(root, 'config/rubric.json'),
      catalogPath: join(root, 'config/challenges.json'),
      dataDir: dir,
      retentionDays: 1,
      mode: 'preview',
      evidenceOnly: false,
      fetchGithub: false,
      includeCvs: false,
      env: { LLM_BASE_URL: LOOPBACK, LLM_MODEL: 'mock-model' },
      transport: mock.fetch,
      log: () => undefined,
    };
    const preview = await evaluate(options);
    const run = await evaluate({ ...options, mode: 'live', approvePreview: preview.previewHash });
    assert.deepEqual([run.evaluated, run.failed, run.evidenceOnly], [2, 0, false]);

    // The v4 request carries no prototype_plan source, and the prompt says why.
    const v4Body = mock.bodies.find((b) => b.includes('Graduate researcher'));
    assert.ok(v4Body);
    assert.ok(!v4Body.includes('\\"field\\":\\"prototype_plan\\"'));
    assert.ok(v4Body.includes('The team was not asked for a prototype plan'));
    // Guard against a vacuous check: the older-form team's request does carry the field.
    const olderBody = mock.bodies.find((b) => b.includes('الميزانية'));
    assert.ok(olderBody?.includes('\\"field\\":\\"prototype_plan\\"'));

    const report = JSON.parse(
      await readFile(join(run.runDir, 'TEAM-002', 'report.json'), 'utf8'),
    ) as { mode: string; rubricVersion: string; score: number | null };
    assert.equal(report.mode, 'scored');
    assert.equal(report.rubricVersion, 'v2-2026-12');
    assert.equal(typeof report.score, 'number');

    const config = ShortlistConfig.parse({
      ...(JSON.parse(await readFile(join(root, 'config/shortlist.json'), 'utf8')) as object),
      target: 1,
      bands: { clearlyIn: 0, borderline: 2 },
    });
    const { folder, result } = await runShortlist(run.runDir, config);
    assert.deepEqual(result.ranked.map((t) => t.alias).sort(), ['TEAM-001', 'TEAM-002']);
    const summary = JSON.parse(await readFile(join(folder, 'summary.json'), 'utf8')) as {
      rubricVersion: string;
    };
    assert.equal(summary.rubricVersion, 'v2-2026-12');
    const records = JSON.parse(await readFile(join(folder, 'decision-records.json'), 'utf8')) as {
      versions: { rubric: string; prompt: string };
    }[];
    assert.ok(records.every((r) => r.versions.rubric === 'v2-2026-12'));
    assert.ok(records.every((r) => r.versions.prompt === 'team-review-v4'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
