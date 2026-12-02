import { z } from 'zod';
import { ModelReport } from './domain.ts';

export const ReportMode = z.enum(['demo', 'evidence-only', 'scored']);

const CriterionScoreSchema = z.object({
  criterion: z.string(),
  rating: z.number(),
  weight: z.number(),
  points: z.number(),
});

/** One team's saved report. Contains aliases and masked quotes only. */
export const StoredReport = z.object({
  run: z.string(),
  team: z.string(),
  mode: ReportMode,
  score: z.number().nullable(),
  criterionScores: z.array(CriterionScoreSchema).nullable(),
  assessment: ModelReport,
  assessableCriteria: z.number(),
  criterionCount: z.number(),
  sourceCount: z.number(),
  track: z.number().nullable(),
  primaryChallenge: z.string().nullable(),
  language: z.enum(['ar', 'en', 'mixed', 'unknown']),
  warnings: z.array(z.string()),
  humanReviewRequired: z.literal(true),
  model: z.string(),
  provider: z.string().nullable(),
  inputHash: z.string(),
  rubricVersion: z.string(),
  catalogVersion: z.string(),
  promptVersion: z.string(),
  maskVersion: z.string(),
  generatedAt: z.string(),
  tokens: z.number().nullable(),
  durationMs: z.number(),
  /** Model calls made for this report (1 + validation retries). Absent in older reports. */
  attempts: z.number().int().min(1).optional(),
});

export type StoredReportType = z.infer<typeof StoredReport>;

function ratingLines(report: StoredReportType): string {
  const lines = report.assessment.ratings.map((r) =>
    [
      `${r.criterion}: ${r.rating === null ? 'Not enough evidence' : `${String(r.rating)}/4`}` +
        ` — ${r.reason} [${r.evidenceIds.join(', ')}]`,
      `Anchor: ${r.anchor ?? 'Not assigned'}`,
      `Support: ${r.support ?? ''}`,
      `Missing: ${(r.missing ?? []).join('; ')}`,
      `Contradictions: ${(r.contradictions ?? []).join('; ')}`,
    ].join('\n'),
  );
  return lines.join('\n') || 'Not scored in this mode.';
}

export function renderReportText(report: StoredReportType): string {
  const { assessment } = report;
  const fit = assessment.challengeFit
    ? JSON.stringify(assessment.challengeFit, null, 2)
    : 'Not assessed in demo mode.';
  const evidence = assessment.evidence
    .map((e) => `${e.source}: ${e.quote}\n${e.interpretation}`)
    .join('\n\n');
  return [
    `${report.team} | ${report.mode}`,
    `Score: ${report.score === null ? 'Not assigned' : String(report.score)}`,
    '',
    assessment.summary,
    '',
    'Challenge assessment:',
    fit,
    '',
    evidence,
    '',
    'Questions:',
    assessment.questions.join('\n'),
    '',
    'Criterion ratings:',
    ratingLines(report),
    '',
    'Unknowns:',
    assessment.unknowns.join('\n'),
    '',
    'Warnings:',
    report.warnings.join('\n'),
    '',
    'Human review required.',
    '',
  ].join('\n');
}
