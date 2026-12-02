import { z } from 'zod';
import { fail } from './core/errors.ts';
import type { Source } from './core/types.ts';

export const Criterion = z
  .object({
    id: z.string().regex(/^[a-z_]+$/),
    label: z.string().min(1),
    definition: z.string().min(1),
    weight: z.number().positive().max(100).nullable(),
    anchors: z.array(z.string().min(1)).length(5),
  })
  .strict();

function weightsSumTo100(criteria: { weight: number | null }[]): boolean {
  const total = criteria.reduce((sum, c) => sum + (c.weight ?? 0), 0);
  return criteria.every((c) => c.weight !== null) && Math.abs(total - 100) <= 1e-8;
}

export const Rubric = z
  .object({
    version: z.string().min(1),
    approved: z.boolean(),
    criteria: z.array(Criterion).min(1),
  })
  .strict()
  .superRefine((rubric, ctx) => {
    if (new Set(rubric.criteria.map((c) => c.id)).size !== rubric.criteria.length) {
      ctx.addIssue({ code: 'custom', message: 'Duplicate criterion' });
    }
    if (rubric.approved && !weightsSumTo100(rubric.criteria)) {
      ctx.addIssue({ code: 'custom', message: 'Approved weights must sum to 100' });
    }
  });

export type RubricType = z.infer<typeof Rubric>;

const FitStatus = z.enum(['aligned', 'partial', 'misaligned', 'needs_clarification']);
export type FitStatusType = z.infer<typeof FitStatus>;

const ChallengeFit = z
  .object({
    selectedChallenge: z.string().nullable(),
    question: z.string().nullable(),
    status: FitStatus,
    reason: z.string().min(1).max(1500),
    evidenceIds: z.array(z.string()),
    alternativeChallenge: z.string().nullable(),
    alternativeReason: z.string().max(1000),
  })
  .strict();

const Evidence = z
  .object({
    id: z.string().regex(/^E\d+$/),
    source: z.string(),
    quote: z.string().min(5).max(800),
    interpretation: z.string().max(800),
    basis: z.literal('self_reported').optional(),
  })
  .strict();

const Rating = z
  .object({
    criterion: z.string(),
    rating: z.number().int().min(0).max(4).nullable(),
    reason: z.string().min(1).max(1000),
    evidenceIds: z.array(z.string()).max(30),
    anchor: z.string().nullable().optional(),
    support: z.string().min(1).max(1500).optional(),
    missing: z.array(z.string().max(600)).max(10).optional(),
    contradictions: z.array(z.string().max(600)).max(10).optional(),
  })
  .strict();

export const ModelReport = z
  .object({
    summary: z.string().min(1).max(2500),
    challengeFit: ChallengeFit.optional(),
    evidence: z.array(Evidence).max(30),
    ratings: z.array(Rating),
    unknowns: z.array(z.string().max(600)).max(15),
    questions: z.array(z.string().max(600)).max(10),
  })
  .strict();

export type Assessment = z.infer<typeof ModelReport>;
export type RatingType = z.infer<typeof Rating>;

function checkEvidence(report: Assessment, sources: readonly Source[]): Set<string> {
  const ids = new Set<string>();
  for (const item of report.evidence) {
    if (ids.has(item.id)) fail('report_invalid', 'Duplicate evidence ID');
    ids.add(item.id);
    const source = sources.find((s) => s.id === item.source);
    if (!source?.text.includes(item.quote))
      fail('report_invalid', 'Unsupported evidence quotation');
  }
  return ids;
}

function checkCriterionSet(report: Assessment, rubric: RubricType): void {
  const ids = report.ratings.map((r) => r.criterion);
  const complete =
    ids.length === rubric.criteria.length &&
    new Set(ids).size === ids.length &&
    ids.every((id) => rubric.criteria.some((c) => c.id === id));
  if (!complete) fail('report_invalid', 'Criterion set mismatch');
}

/** Structural validation: real quotes, known evidence IDs, the expected criteria. */
export function validateReport(
  raw: unknown,
  sources: readonly Source[],
  rubric: RubricType,
  evidenceOnly: boolean,
): Assessment {
  const parsed = ModelReport.safeParse(raw);
  if (!parsed.success) fail('report_invalid', 'Report does not match the expected schema');
  const report = parsed.data;
  const ids = checkEvidence(report, sources);
  if (evidenceOnly && report.ratings.length) {
    fail('report_invalid', 'Evidence-only report contains ratings');
  }
  if (!evidenceOnly) checkCriterionSet(report, rubric);
  for (const rating of report.ratings) {
    if (rating.evidenceIds.some((id) => !ids.has(id))) {
      fail('report_invalid', 'Unknown evidence reference');
    }
    if (rating.rating !== null && !rating.evidenceIds.length) {
      fail('report_invalid', 'Rating without evidence');
    }
  }
  return report;
}
