import { z } from 'zod';
import { fail } from './core/errors.ts';
import type { Source } from './core/types.ts';
import type { Assessment, RatingType, RubricType } from './domain.ts';

const Challenge = z.object({
  code: z.string().regex(/^[1-3]\.[1-3]$/),
  track: z.number().int(),
  title: z.string(),
  problem: z.string(),
  question: z.string(),
  suggestedData: z.string(),
});

const Track = z.object({
  number: z.number().int(),
  name: z.string(),
  slug: z.string(),
  arabic: z.string(),
});

export const Catalog = z
  .object({
    version: z.string().min(1),
    source: z.object({ filename: z.string(), sha256: z.string().length(64) }),
    constraints: z.array(z.string()),
    tracks: z.array(Track),
    challenges: z.array(Challenge),
  })
  .superRefine((catalog, ctx) => {
    const codes = new Set(catalog.challenges.map((c) => c.code));
    if (catalog.challenges.length !== 9 || codes.size !== 9) {
      ctx.addIssue({ code: 'custom', message: 'Expected nine unique challenges' });
    }
    if (catalog.tracks.length !== 3 || new Set(catalog.tracks.map((t) => t.number)).size !== 3) {
      ctx.addIssue({ code: 'custom', message: 'Expected three unique tracks' });
    }
    for (const challenge of catalog.challenges) {
      const trackMatches = challenge.track === Number(challenge.code[0]);
      if (!trackMatches || !catalog.tracks.some((t) => t.number === challenge.track)) {
        ctx.addIssue({ code: 'custom', message: 'Challenge/track mismatch' });
      }
    }
  });

export type CatalogType = z.infer<typeof Catalog>;
export type ChallengeType = z.infer<typeof Challenge>;

export const challengeContextSchema = z.object({
  version: z.string(),
  constraints: z.array(z.string()),
  selectedTrack: z.number().nullable(),
  primary: z.string().nullable(),
  secondary: z.string().nullable(),
  needsClarification: z.boolean(),
  warnings: z.array(z.string()),
  challenges: z.array(Challenge),
});

export type ChallengeContext = z.infer<typeof challengeContextSchema>;

/** Fields whose content can justify a challenge-fit judgement (not the label itself). */
const IDEA_FIELDS = ['team_idea', 'prototype_plan'];

function fieldText(sources: readonly Source[], field: string): string {
  return sources.find((s) => s.field === field)?.text.trim() ?? '';
}

function findTrack(catalog: CatalogType, label: string): z.infer<typeof Track> | undefined {
  const wanted = label.toLowerCase();
  return catalog.tracks.find((t) =>
    [t.name, t.slug, t.arabic, `Track ${String(t.number)} · ${t.name}`].some(
      (value) => value.toLowerCase() === wanted,
    ),
  );
}

export function challengeContext(
  sources: readonly Source[],
  catalog: CatalogType,
): ChallengeContext {
  const track = findTrack(catalog, fieldText(sources, 'track'));
  const primary = fieldText(sources, 'challenge_1');
  const secondary = fieldText(sources, 'challenge_2');
  const warnings: string[] = [];
  if (!track) warnings.push('Missing or unrecognized track; clarify before scoring relevance.');
  if (!primary) warnings.push('No primary challenge selected; clarify before scoring relevance.');
  for (const code of [primary, secondary].filter(Boolean)) {
    const challenge = catalog.challenges.find((c) => c.code === code);
    if (!challenge) {
      warnings.push('Unrecognized challenge code; clarify before scoring relevance.');
    } else if (track && challenge.track !== track.number) {
      warnings.push('Selected challenge belongs to another track; clarify the selection.');
    }
  }
  const known = (code: string): string | null =>
    catalog.challenges.some((c) => c.code === code) ? code : null;
  return {
    version: catalog.version,
    constraints: catalog.constraints,
    selectedTrack: track?.number ?? null,
    primary: known(primary),
    secondary: known(secondary),
    needsClarification: warnings.length > 0,
    warnings,
    challenges: catalog.challenges,
  };
}

function checkFit(report: Assessment, sources: readonly Source[], context: ChallengeContext): void {
  const fit = report.challengeFit;
  if (!fit) fail('grounding_invalid', 'Missing challenge assessment');
  if (fit.selectedChallenge !== context.primary) {
    fail('grounding_invalid', 'Assessment changed selected challenge');
  }
  const target = context.challenges.find((c) => c.code === fit.selectedChallenge);
  if (fit.question !== (target?.question ?? null)) {
    fail('grounding_invalid', 'Challenge question does not match official catalog');
  }
  if (context.needsClarification && fit.status !== 'needs_clarification') {
    fail('grounding_invalid', 'Unresolved challenge selection must be flagged');
  }
  const alternative = fit.alternativeChallenge;
  const validAlternative =
    alternative === null ||
    (context.challenges.some((c) => c.code === alternative) &&
      alternative !== fit.selectedChallenge &&
      fit.alternativeReason.length > 0);
  if (!validAlternative) fail('grounding_invalid', 'Invalid alternative challenge');

  const ids = new Set(report.evidence.map((e) => e.id));
  if (fit.evidenceIds.some((id) => !ids.has(id))) {
    fail('grounding_invalid', 'Unknown challenge evidence');
  }
  if (fit.status === 'needs_clarification') return;
  if (!fit.evidenceIds.length) fail('grounding_invalid', 'Challenge assessment has no evidence');
  const cited = report.evidence.filter((e) => fit.evidenceIds.includes(e.id));
  const citesIdea = cited.some((e) =>
    sources.some((s) => s.id === e.source && IDEA_FIELDS.includes(s.field)),
  );
  if (!citesIdea) {
    fail('grounding_invalid', 'Relevance must cite the proposed idea or plan, not a label or CV');
  }
}

function checkRelevanceConsistency(rating: RatingType, status: string): void {
  if (rating.criterion !== 'problem') return;
  if (status === 'needs_clarification' && rating.rating !== null) {
    fail('grounding_invalid', 'Unclear relevance must not have a numeric rating');
  }
  if (rating.rating === null) return;
  if (status === 'misaligned' && rating.rating > 1) {
    fail('grounding_invalid', 'Relevance rating contradicts misalignment');
  }
  if (status === 'partial' && rating.rating > 2) {
    fail('grounding_invalid', 'Relevance rating contradicts partial alignment');
  }
  if (status === 'aligned' && rating.rating < 3) {
    fail('grounding_invalid', 'Relevance rating contradicts direct alignment');
  }
}

function checkRating(rating: RatingType, rubric: RubricType): void {
  const criterion = rubric.criteria.find((c) => c.id === rating.criterion);
  if (!criterion) fail('grounding_invalid', 'Unknown criterion');
  if (rating.rating === null) {
    if (rating.anchor !== null || !rating.missing?.length) {
      fail('grounding_invalid', 'Unrated criterion requires a missing-evidence explanation');
    }
    return;
  }
  if (rating.anchor !== criterion.anchors[rating.rating]) {
    fail('grounding_invalid', 'Rating does not match selected anchor');
  }
  if (!rating.support || !rating.missing || !rating.contradictions) {
    fail('grounding_invalid', 'Incomplete criterion assessment');
  }
}

/** Shown to reviewers and used as the shortlist's human-review reason. */
export const UNCLEAR_RELEVANCE_REASON = 'idea too unclear to judge challenge relevance';

/**
 * Repairs one known model slip: challenge fit "needs_clarification" together with a numeric
 * relevance ("problem") rating. The rating is set to null with a missing-evidence note, so the
 * team goes to human review instead of failing. Every other inconsistency is left for
 * validateGrounding() to reject. Returns the report unchanged when there is nothing to repair.
 */
export function normaliseRelevance(report: Assessment): {
  report: Assessment;
  warning: string | null;
} {
  const unclear = report.challengeFit?.status === 'needs_clarification';
  const slipped = report.ratings.some((r) => r.criterion === 'problem' && r.rating !== null);
  if (!unclear || !slipped) return { report, warning: null };
  const ratings = report.ratings.map((r) =>
    r.criterion !== 'problem' || r.rating === null
      ? r
      : {
          ...r,
          rating: null,
          anchor: null,
          evidenceIds: [],
          missing: [...(r.missing ?? []), `The ${UNCLEAR_RELEVANCE_REASON}.`].slice(-10),
        },
  );
  return {
    report: { ...report, ratings },
    warning:
      `Challenge relevance not rated: ${UNCLEAR_RELEVANCE_REASON}. The model returned a ` +
      'numeric relevance rating with an unclear challenge fit; it was removed. Human review.',
  };
}

/** Checks the report against the official catalog and the rubric's anchors. */
export function validateGrounding(
  report: Assessment,
  sources: readonly Source[],
  rubric: RubricType,
  context: ChallengeContext,
): void {
  checkFit(report, sources, context);
  for (const item of report.evidence) {
    if (item.basis !== 'self_reported') {
      fail('grounding_invalid', 'Current sources do not independently verify claims');
    }
  }
  const status = report.challengeFit?.status ?? 'needs_clarification';
  for (const rating of report.ratings) {
    checkRating(rating, rubric);
    checkRelevanceConsistency(rating, status);
  }
}
