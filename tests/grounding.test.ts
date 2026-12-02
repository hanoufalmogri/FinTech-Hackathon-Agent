import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Benchmark, runBenchmark } from '../src/benchmark.ts';
import { challengeContext, validateGrounding } from '../src/challenges.ts';
import { validateReport } from '../src/domain.ts';
import { importCsv, maskingIdentities } from '../src/core/import.ts';
import { invoke } from '../src/core/model.ts';
import { assertPrivate, sanitizeSources } from '../src/core/privacy.ts';
import { fingerprint, PROMPT_VERSION, requestBody } from '../src/prompt.ts';
import { catalog, draftRubric as rubric, fixtureCsv, LOOPBACK } from './helpers.ts';

const imported = importCsv(fixtureCsv);
const team = imported.teams[0];
assert.ok(team);
const identities = maskingIdentities(team, imported);
const sources = sanitizeSources(team.sources, identities);
const context = challengeContext(team.sources, catalog);
const idea = sources.find((s) => s.field === 'team_idea');
assert.ok(idea);
const question = catalog.challenges.find((c) => c.code === '1.1')?.question ?? null;

function raw(): {
  summary: string;
  evidence: {
    id: string;
    source: string;
    quote: string;
    interpretation: string;
    basis: 'self_reported';
  }[];
  ratings: never[];
  unknowns: string[];
  questions: string[];
  challengeFit: {
    selectedChallenge: string;
    question: string | null;
    status: 'aligned';
    reason: string;
    evidenceIds: string[];
    alternativeChallenge: null;
    alternativeReason: string;
  };
} {
  assert.ok(idea);
  return {
    summary: 'Synthetic test response.',
    evidence: [
      {
        id: 'E1',
        source: idea.id,
        quote: idea.text,
        interpretation: 'A budgeting aid.',
        basis: 'self_reported',
      },
    ],
    ratings: [],
    unknowns: ['Implementation has not been verified.'],
    questions: ['How will understanding be measured?'],
    challengeFit: {
      selectedChallenge: '1.1',
      question,
      status: 'aligned',
      reason: 'Explains budgeting.',
      evidenceIds: ['E1'],
      alternativeChallenge: null,
      alternativeReason: '',
    },
  };
}

test('official catalog contains all nine challenges and the no-customer-data constraint', () => {
  assert.equal(catalog.challenges.length, 9);
  assert.ok(catalog.constraints[0]?.includes('Real customer data'));
  assert.ok(catalog.challenges.every((c) => c.question.startsWith('How might we')));
  assert.equal(context.primary, '1.1');
  assert.equal(context.needsClarification, false);
});

test('export track labels, mismatches and missing selections are handled explicitly', () => {
  const relabel = team.sources.map((s) =>
    s.field === 'track' ? { ...s, text: 'Track 2 · Operational Efficiency' } : s,
  );
  assert.equal(challengeContext(relabel, catalog).selectedTrack, 2);
  const mismatch = team.sources.map((s) => (s.field === 'challenge_1' ? { ...s, text: '2.1' } : s));
  assert.ok(challengeContext(mismatch, catalog).needsClarification);
  const missing = team.sources.filter((s) => s.field !== 'challenge_1');
  assert.ok(challengeContext(missing, catalog).needsClarification);
});

test('v2 payload contains official descriptions without applicant identifiers', () => {
  const body = requestBody(sources, rubric, true, 'mock', context);
  assertPrivate(
    JSON.stringify(body),
    identities,
    JSON.stringify(requestBody([], rubric, true, 'mock', context)),
  );
  const data = JSON.parse(body.messages[1]?.content ?? '') as {
    official_challenge_context: { challenges: unknown[] };
  };
  assert.equal(data.official_challenge_context.challenges.length, 9);
  assert.ok(!JSON.stringify(body).includes('Noura'));
  const changed = requestBody(sources, rubric, true, 'mock', { ...context, version: 'changed' });
  assert.notEqual(fingerprint(body, rubric), fingerprint(changed, rubric));
});

const GROUNDING_TEST =
  'grounding rejects invented challenge questions, label-only citations and verified claims';
test(GROUNDING_TEST, () => {
  const report = validateReport(raw(), sources, rubric, true);
  validateGrounding(report, sources, rubric, context);
  const fit = raw().challengeFit;
  assert.throws(() => {
    validateGrounding(
      { ...report, challengeFit: { ...fit, question: 'Invented' } },
      sources,
      rubric,
      context,
    );
  });
  const label = sources.find((s) => s.field === 'track');
  assert.ok(label);
  const labelOnly = {
    ...report,
    evidence: [
      {
        ...raw().evidence[0],
        source: label.id,
        quote: label.text,
      } as (typeof report.evidence)[number],
    ],
  };
  assert.throws(() => {
    validateGrounding(labelOnly, sources, rubric, context);
  });
  const verified = { ...raw(), evidence: [{ ...raw().evidence[0], basis: 'verified' }] };
  assert.throws(() => validateReport(verified, sources, rubric, true));
});

test('a numeric rating must name its exact anchor and support', () => {
  const report = validateReport(raw(), sources, rubric, true);
  const c = rubric.criteria[0];
  assert.ok(c);
  const rating = {
    criterion: c.id,
    rating: 2,
    reason: 'Claim',
    evidenceIds: ['E1'],
    anchor: c.anchors[2],
    support: 'Specific work described.',
    missing: [],
    contradictions: [],
  };
  validateGrounding({ ...report, ratings: [rating] }, sources, rubric, context);
  assert.throws(() => {
    validateGrounding(
      { ...report, ratings: [{ ...rating, anchor: c.anchors[3] }] },
      sources,
      rubric,
      context,
    );
  });
  assert.throws(() => {
    validateGrounding(
      { ...report, ratings: [{ ...rating, rating: null, anchor: null, missing: [] }] },
      sources,
      rubric,
      context,
    );
  });
});

test('mocked single-call v2 pipeline validates a grounded evidence-only report', async () => {
  let calls = 0;
  const transport = (() => {
    calls++;
    return Promise.resolve(
      Response.json({ choices: [{ message: { content: JSON.stringify(raw()) } }] }),
    );
  }) as typeof fetch;
  const result = await invoke(requestBody(sources, rubric, true, 'mock', context), identities, {
    baseUrl: LOOPBACK,
    allowRemote: false,
    apiKey: '',
    timeoutMs: 1000,
    transport,
    baseline: requestBody([], rubric, true, 'mock', context),
  });
  const report = validateReport(result.raw, sources, rubric, true);
  validateGrounding(report, sources, rubric, context);
  assert.equal(calls, 1);
});

test('benchmark split guard prevents family leakage', () => {
  const item = {
    id: 'a',
    family: 'F',
    split: 'calibration',
    report: 'r.json',
    expectedFit: null,
    ratings: {},
    referenceRationale: '',
  };
  assert.throws(() =>
    Benchmark.parse({
      version: 'v',
      rubricVersion: 'r',
      catalogVersion: 'c',
      promptVersion: 'p',
      referenceStatus: 'draft',
      cases: [item, { ...item, id: 'b', split: 'holdout' }],
    }),
  );
});

test('benchmark counts invalid reports, uses references and never calls a provider', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-benchmark-'));
  try {
    const folder = join(dir, 'run-abcd');
    const teamPath = join(folder, 'TEAM-001');
    await mkdir(teamPath, { recursive: true });
    await writeFile(
      join(folder, 'metadata.json'),
      JSON.stringify({
        run: 'run-abcd',
        rubric,
        mapping: { 'TEAM-001': 'X' },
        expiresAt: '2099-01-01T00:00:00Z',
      }),
    );
    await writeFile(
      join(teamPath, 'preview.json'),
      JSON.stringify({ request: requestBody(sources, rubric, true, 'mock', context) }),
    );
    await writeFile(
      join(teamPath, 'report.json'),
      JSON.stringify({
        mode: 'evidence-only',
        rubricVersion: rubric.version,
        catalogVersion: catalog.version,
        promptVersion: PROMPT_VERSION,
        assessment: raw(),
      }),
    );
    const common = { split: 'calibration', ratings: {}, referenceRationale: 'Synthetic harness.' };
    const manifest = {
      version: 'synthetic-test',
      rubricVersion: rubric.version,
      catalogVersion: catalog.version,
      promptVersion: PROMPT_VERSION,
      referenceStatus: 'draft',
      cases: [
        {
          ...common,
          id: 'sample',
          family: 'sample',
          report: join(teamPath, 'report.json'),
          expectedFit: 'aligned',
        },
        {
          ...common,
          id: 'missing',
          family: 'missing',
          report: join(dir, 'missing.json'),
          expectedFit: 'partial',
        },
      ],
    };
    const file = join(dir, 'benchmark.json');
    await writeFile(file, JSON.stringify(manifest));
    const result = await runBenchmark(file, 'calibration');
    assert.equal(result.validCases, 1);
    assert.equal(result.failedCases, 1);
    assert.equal(result.fitAgreement, 1);
    assert.equal(result.totalCases, 2);
    await assert.rejects(runBenchmark(file, 'holdout'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fictional name changes yield identical sanitized evidence', () => {
  const swaps: [string, string][] = [
    ['نورة', 'ميرا'],
    ['Noura', 'Mira'],
    ['Nourah', 'Mirah'],
    ['العتيبي', 'الفرضي'],
    ['Alotaibi', 'Alfardi'],
    ['noura.alotaibi', 'mira.alfardi'],
    ['nouraotb', 'miraotb'],
    ['عمر', 'زياد'],
    ['Omar', 'Ziad'],
    ['الحربي', 'الوهمي'],
    ['Al-Harbi', 'Al-Wahmi'],
    ['omar.harbi', 'ziad.wahmi'],
    ['omar-harbi', 'ziad-wahmi'],
  ];
  let variant = fixtureCsv;
  for (const [from, to] of swaps) variant = variant.replaceAll(from, to);
  const sanitize = (csv: string): unknown => {
    const result = importCsv(csv);
    return result.teams.map((t) => sanitizeSources(t.sources, maskingIdentities(t, result)));
  };
  assert.deepEqual(sanitize(fixtureCsv), sanitize(variant));
});
