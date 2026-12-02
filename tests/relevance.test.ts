import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  challengeContext,
  normaliseRelevance,
  UNCLEAR_RELEVANCE_REASON,
  validateGrounding,
} from '../src/challenges.ts';
import { importCsv, maskingIdentities } from '../src/core/import.ts';
import type { ChatRequest } from '../src/core/model.ts';
import { sanitizeSources } from '../src/core/privacy.ts';
import { validateReport, type Assessment } from '../src/domain.ts';
import { evaluate, type EvaluateOptions } from '../src/pipeline.ts';
import { runShortlist, ShortlistConfig } from '../src/shortlist.ts';
import {
  catalog,
  fixtureCsv,
  LOOPBACK,
  root,
  syntheticReply,
  testApprovedRubric as rubric,
  writeRubric,
} from './helpers.ts';

const imported = importCsv(fixtureCsv);
const team = imported.teams[0];
assert.ok(team);
const sources = sanitizeSources(team.sources, maskingIdentities(team, imported));
const context = challengeContext(team.sources, catalog);
const idea = sources.find((s) => s.field === 'team_idea');
assert.ok(idea);
const question = catalog.challenges.find((c) => c.code === '1.1')?.question ?? null;

type Status = 'aligned' | 'needs_clarification';

/** A full rated report; `problem` is the relevance rating under test. */
function report(status: Status, problem: number | null): Assessment {
  assert.ok(idea);
  const ratings = rubric.criteria.map((c) => {
    const value = c.id === 'problem' ? problem : 2;
    return value === null
      ? {
          criterion: c.id,
          rating: null,
          reason: 'Unclear.',
          evidenceIds: [],
          anchor: null,
          support: 'n/a',
          missing: ['Not stated.'],
          contradictions: [],
        }
      : {
          criterion: c.id,
          rating: value,
          reason: 'Stated.',
          evidenceIds: ['E1'],
          anchor: c.anchors[value],
          support: 'Quoted plan.',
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
        quote: idea.text.slice(0, 120),
        interpretation: 'Idea.',
        basis: 'self_reported' as const,
      },
    ],
    ratings,
    unknowns: [],
    questions: [],
    challengeFit: {
      selectedChallenge: '1.1',
      question,
      status,
      reason: 'Synthetic.',
      evidenceIds: ['E1'],
      alternativeChallenge: null,
      alternativeReason: '',
    },
  };
  return validateReport(raw, sources, rubric, false);
}

test('vague idea + numeric relevance: normalised to null, not failed', () => {
  const slipped = report('needs_clarification', 3);
  // Without normalisation this is exactly the reported failure.
  assert.throws(() => {
    validateGrounding(slipped, sources, rubric, context);
  }, /Unclear relevance must not have a numeric rating/);

  const { report: fixed, warning } = normaliseRelevance(slipped);
  validateGrounding(fixed, sources, rubric, context);
  const problem = fixed.ratings.find((r) => r.criterion === 'problem');
  assert.ok(problem);
  assert.equal(problem.rating, null);
  assert.equal(problem.anchor, null);
  assert.ok(problem.missing?.some((m) => m.includes(UNCLEAR_RELEVANCE_REASON)));
  assert.ok(warning?.includes(UNCLEAR_RELEVANCE_REASON));
  // Every other criterion is kept exactly as the model returned it.
  for (const r of fixed.ratings.filter((x) => x.criterion !== 'problem')) {
    assert.deepEqual(
      r,
      slipped.ratings.find((x) => x.criterion === r.criterion),
    );
  }
});

test('aligned + null relevance: unchanged', () => {
  const original = report('aligned', null);
  const { report: same, warning } = normaliseRelevance(original);
  assert.equal(same, original);
  assert.equal(warning, null);
  validateGrounding(same, sources, rubric, context);
});

test('aligned + numeric relevance and unclear + null relevance: unchanged', () => {
  for (const original of [report('aligned', 3), report('needs_clarification', null)]) {
    const { report: same, warning } = normaliseRelevance(original);
    assert.equal(same, original);
    assert.equal(warning, null);
  }
});

test('normalisation does not hide any other inconsistency', () => {
  const slipped = report('needs_clarification', 3);
  const wrongAnchor = {
    ...slipped,
    ratings: slipped.ratings.map((r) =>
      r.criterion === 'execution' ? { ...r, anchor: 'Not the rubric anchor.' } : r,
    ),
  };
  const { report: fixed } = normaliseRelevance(wrongAnchor);
  assert.throws(() => {
    validateGrounding(fixed, sources, rubric, context);
  }, /Rating does not match selected anchor/);
});

test('end to end: the slip lands in human review, not "evaluation failed"', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-relevance-'));
  // Mocked model: for TEAM-001 (budgeting idea) it reports an unclear fit but still rates
  // relevance 3, the exact slip seen with real models. TEAM-002 gets a consistent reply.
  const transport = ((_url: string, init?: RequestInit) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as ChatRequest;
    const reply = syntheticReply(body, () => 2) as Assessment;
    if (body.messages[1]?.content.includes('الميزانية')) {
      const anchor = rubric.criteria.find((c) => c.id === 'problem')?.anchors[3] ?? null;
      reply.challengeFit = {
        ...(reply.challengeFit ?? {
          selectedChallenge: null,
          question: null,
          reason: '',
          evidenceIds: [],
          alternativeChallenge: null,
          alternativeReason: '',
        }),
        status: 'needs_clarification',
      };
      reply.ratings = reply.ratings.map((r) =>
        r.criterion === 'problem'
          ? { ...r, rating: 3, anchor, evidenceIds: ['E1'], support: 'Buzzwords.', missing: [] }
          : r,
      );
    }
    return Promise.resolve(
      Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
    );
  }) as typeof fetch;
  try {
    const options: EvaluateOptions = {
      input: join(root, 'fixtures/applications.csv'),
      rubricPath: await writeRubric(dir, rubric),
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
    const preview = await evaluate(options);
    const run = await evaluate({ ...options, mode: 'live', approvePreview: preview.previewHash });
    assert.deepEqual([run.evaluated, run.failed], [2, 0]);
    assert.ok(!(await readdir(join(run.runDir, 'TEAM-001'))).includes('error.json'));

    const saved = JSON.parse(
      await readFile(join(run.runDir, 'TEAM-001', 'report.json'), 'utf8'),
    ) as Assessment & { score: number | null; warnings: string[]; assessment: Assessment };
    assert.equal(saved.score, null);
    assert.equal(saved.assessment.ratings.find((r) => r.criterion === 'problem')?.rating, null);
    assert.ok(saved.warnings.some((w) => w.includes(UNCLEAR_RELEVANCE_REASON)));

    const config = ShortlistConfig.parse({
      version: 't',
      target: 1,
      bands: { clearlyIn: 0, borderline: 2 },
      tieBreakOrder: [],
      quotas: { tracks: {}, challenges: {} },
    });
    const { result } = await runShortlist(run.runDir, config);
    assert.deepEqual(
      result.ranked.map((t) => t.alias),
      ['TEAM-002'],
    );
    assert.ok(
      result.needsHumanReview.some(
        (r) => r.alias === 'TEAM-001' && r.reason === UNCLEAR_RELEVANCE_REASON,
      ),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
