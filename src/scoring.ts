import type { Assessment, RubricType } from './domain.ts';

/** Per-criterion contribution to the total, in points out of the criterion's weight. */
export interface CriterionScore {
  criterion: string;
  rating: number;
  weight: number;
  points: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Ratings for every criterion, or null when the rubric is unapproved or any criterion
 * could not be assessed. A missing rating is never imputed as zero.
 */
export function criterionScores(report: Assessment, rubric: RubricType): CriterionScore[] | null {
  if (!rubric.approved || report.ratings.length !== rubric.criteria.length) return null;
  const scores: CriterionScore[] = [];
  for (const criterion of rubric.criteria) {
    const found = report.ratings.find((r) => r.criterion === criterion.id);
    if (!found || found.rating === null || criterion.weight === null) return null;
    scores.push({
      criterion: criterion.id,
      rating: found.rating,
      weight: criterion.weight,
      points: round2((criterion.weight * found.rating) / 4),
    });
  }
  return scores;
}

/** team_score = sum(weight_i * rating_i / 4), rounded to two decimals; null if not scorable. */
export function score(report: Assessment, rubric: RubricType): number | null {
  const scores = criterionScores(report, rubric);
  if (!scores) return null;
  return round2(scores.reduce((total, s) => total + (s.weight * s.rating) / 4, 0));
}

/** Same arithmetic for stored ratings under alternative weights (sensitivity analysis). */
export function weightedTotal(ratings: readonly number[], weights: readonly number[]): number {
  return round2(ratings.reduce((sum, rating, i) => sum + (rating * (weights[i] ?? 0)) / 4, 0));
}
