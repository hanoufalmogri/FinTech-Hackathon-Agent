import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { analyze, type Pair } from './analysis.ts';
import { challengeContextSchema, validateGrounding } from './challenges.ts';
import { fail, reasonOf } from './core/errors.ts';
import { isExpired, load, loadMetadata } from './core/reports.ts';
import type { Source } from './core/types.ts';
import { Rubric, validateReport, type Assessment, type FitStatusType } from './domain.ts';
import { PROMPT_VERSION } from './prompt.ts';

const Status = z.enum(['aligned', 'partial', 'misaligned', 'needs_clarification']);

const Case = z.object({
  id: z.string().min(1),
  family: z.string().min(1),
  split: z.enum(['calibration', 'holdout']),
  report: z.string().min(1),
  expectedFit: Status.nullable(),
  ratings: z.record(z.string(), z.number().int().min(0).max(4).nullable()),
  referenceRationale: z.string(),
  equivalenceReviewed: z.boolean().default(false),
});
type CaseType = z.infer<typeof Case>;

export const Benchmark = z
  .object({
    version: z.string(),
    rubricVersion: z.string(),
    catalogVersion: z.string(),
    promptVersion: z.string(),
    referenceStatus: z.enum(['draft', 'human_reviewed']),
    cases: z.array(Case).min(1),
  })
  .superRefine((b, ctx) => {
    if (new Set(b.cases.map((c) => c.id)).size !== b.cases.length) {
      ctx.addIssue({ code: 'custom', message: 'Duplicate case IDs' });
    }
    const families = new Map<string, string>();
    for (const c of b.cases) {
      const split = families.get(c.family);
      if (split !== undefined && split !== c.split) {
        ctx.addIssue({
          code: 'custom',
          message: 'Variants of one team cannot cross calibration/holdout splits',
        });
      }
      families.set(c.family, c.split);
    }
    const unlabeled = b.cases.some(
      (c) =>
        !c.referenceRationale.trim() || (c.expectedFit === null && !Object.keys(c.ratings).length),
    );
    if (b.referenceStatus === 'human_reviewed' && unlabeled) {
      ctx.addIssue({ code: 'custom', message: 'Human-reviewed cases need labels and rationale' });
    }
  });
type BenchmarkType = z.infer<typeof Benchmark>;

const BenchReport = z.object({
  mode: z.string(),
  rubricVersion: z.string(),
  catalogVersion: z.string(),
  promptVersion: z.string(),
  assessment: z.unknown(),
});

const Preview = z.object({
  request: z.object({ messages: z.array(z.object({ content: z.string().optional() })).min(2) }),
});

const Payload = z.object({
  untrusted_sources: z.array(
    z.object({
      id: z.string(),
      member: z.string().nullable(),
      field: z.string(),
      text: z.string(),
      kind: z.enum(['application', 'cv', 'github']),
    }),
  ),
  official_challenge_context: challengeContextSchema.nullable(),
});

export async function benchmarkTemplate(runFolder: string): Promise<BenchmarkType> {
  const path = resolve(runFolder);
  const meta = await loadMetadata(path);
  if (!meta.catalogVersion) fail('benchmark_invalid', 'Generate a v2 evaluation run first');
  const rubric = Rubric.parse(meta.rubric);
  return {
    version: 'benchmark-draft-v1',
    rubricVersion: rubric.version,
    catalogVersion: meta.catalogVersion,
    promptVersion: PROMPT_VERSION,
    referenceStatus: 'draft',
    cases: Object.keys(meta.mapping)
      .filter((alias) => !(meta.needsHumanReview ?? []).some((entry) => entry.alias === alias))
      .map((alias) => ({
        id: alias,
        family: alias,
        split: 'calibration',
        report: join(path, alias, 'report.json'),
        expectedFit: null,
        ratings: {},
        referenceRationale: '',
        equivalenceReviewed: false,
      })),
  };
}

interface ValidCase {
  c: CaseType;
  assessment: Assessment;
}

type Outcome =
  | {
      id: string;
      valid: true;
      expectedFit: FitStatusType | null;
      observedFit: FitStatusType;
      fitMatches: boolean | null;
      unassessableRatingPairs: number;
    }
  | { id: string; valid: false; reason: string; error: string };

async function checkCase(b: BenchmarkType, file: string, c: CaseType): Promise<Assessment> {
  const reportPath = resolve(dirname(file), c.report);
  const report = BenchReport.parse(await load(reportPath));
  const preview = Preview.parse(await load(join(dirname(reportPath), 'preview.json')));
  const meta = await loadMetadata(dirname(dirname(reportPath)));
  if (isExpired(meta)) fail('benchmark_invalid', 'Expired run');
  const versionMismatch =
    report.rubricVersion !== b.rubricVersion ||
    report.catalogVersion !== b.catalogVersion ||
    report.promptVersion !== b.promptVersion;
  if (report.mode === 'demo' || versionMismatch) {
    fail('benchmark_invalid', 'Version mismatch or demo report');
  }
  const payload = Payload.parse(JSON.parse(preview.request.messages[1]?.content ?? ''));
  const rubric = Rubric.parse(meta.rubric);
  const context = payload.official_challenge_context;
  if (rubric.version !== b.rubricVersion || context?.version !== b.catalogVersion) {
    fail('benchmark_invalid', 'Stored context version mismatch');
  }
  const sources: Source[] = payload.untrusted_sources;
  const assessment = validateReport(
    report.assessment,
    sources,
    rubric,
    report.mode === 'evidence-only',
  );
  validateGrounding(assessment, sources, rubric, context);
  if (Object.keys(c.ratings).some((id) => !rubric.criteria.some((r) => r.id === id))) {
    fail('benchmark_invalid', 'Unknown reference criterion');
  }
  return assessment;
}

function consistency(valid: ValidCase[]): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  // Compare meaning-preserving variants only when an organizer has checked equivalence.
  for (const family of new Set(valid.map((x) => x.c.family))) {
    const variants = valid.filter((x) => x.c.family === family && x.c.equivalenceReviewed);
    if (variants.length < 2) continue;
    const [base, ...others] = variants;
    for (const v of others) {
      rows.push({
        family,
        baseline: base.c.id,
        variant: v.c.id,
        fitChanged: base.assessment.challengeFit?.status !== v.assessment.challengeFit?.status,
        ratingDifferences: base.assessment.ratings.map((r) => {
          const other = v.assessment.ratings.find((x) => x.criterion === r.criterion);
          const otherRating = other?.rating ?? null;
          return {
            criterion: r.criterion,
            difference: r.rating === null || otherRating === null ? null : otherRating - r.rating,
          };
        }),
      });
    }
  }
  return rows;
}

function confusionOf(labeled: Extract<Outcome, { valid: true }>[]): Record<string, number> {
  const confusion: Record<string, number> = {};
  for (const x of labeled) {
    const key = `${String(x.expectedFit)} -> ${x.observedFit}`;
    confusion[key] = (confusion[key] ?? 0) + 1;
  }
  return confusion;
}

// Paired intervals assume one independent team per observation; variants violate that.
function agreementFor(
  pairs: Pair[],
  hasVariants: boolean,
): ReturnType<typeof analyze>['agreement'] {
  const agreement = analyze({ pairs }).agreement;
  if (!hasVariants) return agreement;
  for (const result of Object.values(agreement)) {
    result.uncertainty = {
      intervals: null,
      warning: 'Variants share team families; intervals suppressed. Use one per family.',
    };
  }
  return agreement;
}

export async function runBenchmark(
  file: string,
  split: 'calibration' | 'holdout',
): Promise<Record<string, unknown>> {
  const b = Benchmark.parse(await load(file));
  if (split === 'holdout' && b.referenceStatus !== 'human_reviewed') {
    fail('benchmark_invalid', 'Holdout evaluation requires human-reviewed references');
  }
  const cases = b.cases.filter((c) => c.split === split);
  if (!cases.length) fail('benchmark_invalid', 'No cases in requested split');
  const pairs: Pair[] = [];
  const outcomes: Outcome[] = [];
  const valid: ValidCase[] = [];
  for (const c of cases) {
    try {
      const assessment = await checkCase(b, file, c);
      let unassessable = 0;
      for (const [criterion, human] of Object.entries(c.ratings)) {
        const agent = assessment.ratings.find((r) => r.criterion === criterion)?.rating ?? null;
        if (human === null || agent === null) unassessable++;
        else pairs.push({ team: c.id, criterion, human, agent });
      }
      const observed = assessment.challengeFit?.status ?? 'needs_clarification';
      outcomes.push({
        id: c.id,
        valid: true,
        expectedFit: c.expectedFit,
        observedFit: observed,
        fitMatches: c.expectedFit === null ? null : observed === c.expectedFit,
        unassessableRatingPairs: unassessable,
      });
      valid.push({ c, assessment });
    } catch (error) {
      outcomes.push({
        id: c.id,
        valid: false,
        reason: reasonOf(error),
        error: 'Missing/expired/demo report, version mismatch, or report validation failed.',
      });
    }
  }
  const labeled = outcomes.filter(
    (x): x is Extract<Outcome, { valid: true }> => x.valid && x.expectedFit !== null,
  );
  const hasVariants = new Set(cases.map((c) => c.family)).size < cases.length;
  const agreement = agreementFor(pairs, hasVariants);
  const confusion = confusionOf(labeled);
  return {
    version: b.version,
    split,
    referenceStatus: b.referenceStatus,
    totalCases: cases.length,
    validCases: valid.length,
    failedCases: cases.length - valid.length,
    labeledFitCases: labeled.length,
    fitAgreement: labeled.length
      ? labeled.filter((x) => x.fitMatches).length / labeled.length
      : null,
    confusion,
    agreement,
    consistency: consistency(valid),
    outcomes,
    limitations: [
      'This command evaluates existing reports; it makes no model calls.',
      'Draft labels are illustrative, not evidence of accuracy. Holdout references must be ' +
        'finalized independently.',
      'Do not tune on holdout results. Families and their variants must stay in one split.',
      'Exact quotes and anchor matching validate structure, not semantic correctness. A human ' +
        'must judge whether the evidence supports the conclusion.',
    ],
  };
}
