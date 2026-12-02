import { z } from 'zod';
import { fail } from './core/errors.ts';
import { weightedTotal } from './scoring.ts';

const Rating = z.number().int().min(0).max(4);

const Dataset = z.object({
  bootstrap: z
    .object({
      iterations: z.number().int().min(200).max(10_000).default(2000),
      seed: z.number().int().min(1).max(2_147_483_646).default(42),
    })
    .default({ iterations: 2000, seed: 42 }),
  pairs: z
    .array(z.object({ team: z.string(), criterion: z.string(), human: Rating, agent: Rating }))
    .default([]),
  repeats: z
    .array(z.object({ team: z.string(), criterion: z.string(), ratings: z.array(Rating).min(2) }))
    .default([]),
  sensitivity: z
    .object({
      criteria: z.array(z.string()).min(1),
      teams: z.array(z.object({ team: z.string(), ratings: z.array(Rating) })),
      scenarios: z
        .array(z.object({ name: z.string(), weights: z.array(z.number().positive()) }))
        .min(1),
    })
    .optional(),
});

export type DatasetInput = z.input<typeof Dataset>;
export type Pair = z.infer<typeof Dataset>['pairs'][number];

export interface Agreement {
  n: number;
  meanAbsoluteError: number;
  meanSignedDifference: number;
  exactAgreement: number;
  quadraticWeightedKappa: number | null;
}

type MetricName = Exclude<keyof Agreement, 'n'>;
const METRICS: MetricName[] = [
  'meanAbsoluteError',
  'meanSignedDifference',
  'exactAgreement',
  'quadraticWeightedKappa',
];

export interface Interval {
  lower: number | null;
  upper: number | null;
  validReplicates: number;
  undefinedReplicates: number;
}

export interface BootstrapResult {
  method: string;
  level: number;
  iterations: number;
  seed: number;
  intervals: Record<MetricName, Interval> | null;
  warning: string;
}

/** Agreement between two 0–4 raters. Positive signed difference: `b` rated higher. */
export function agreement(a: readonly number[], b: readonly number[]): Agreement {
  if (a.length !== b.length || !a.length) fail('analysis_invalid', 'Paired ratings required');
  if ([...a, ...b].some((x) => !Number.isInteger(x) || x < 0 || x > 4)) {
    fail('analysis_invalid', 'Ordinal ratings must be 0–4');
  }
  const n = a.length;
  const countsA = Array<number>(5).fill(0);
  const countsB = Array<number>(5).fill(0);
  let observed = 0;
  for (let i = 0; i < n; i++) {
    observed += (a[i] - b[i]) ** 2 / 16;
    countsA[a[i]]++;
    countsB[b[i]]++;
  }
  let expected = 0;
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) expected += (countsA[i] * countsB[j] * (i - j) ** 2) / 16;
  }
  observed /= n;
  expected /= n * n;
  return {
    n,
    meanAbsoluteError: a.reduce((s, x, i) => s + Math.abs(x - b[i]), 0) / n,
    meanSignedDifference: b.reduce((s, x, i) => s + x - a[i], 0) / n,
    exactAgreement: a.filter((x, i) => x === b[i]).length / n,
    quadraticWeightedKappa: expected === 0 ? null : 1 - observed / expected,
  };
}

/** Park–Miller generator so intervals are reproducible from the seed. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

function percentile(sorted: number[], p: number): number {
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo);
}

const BOOTSTRAP_WARNING =
  'Exploratory intervals assume sampled teams represent the target population. Five teams ' +
  'is only a minimum computation guard, not an adequate study size. These are not individual ' +
  'success probabilities; kappa intervals are withheld if more than 5% of replicates are ' +
  'undefined.';

// Each row is one unique team for a given criterion. Resample intact paired ratings.
export function bootstrapAgreement(
  a: readonly number[],
  b: readonly number[],
  iterations = 2000,
  seed = 42,
): BootstrapResult {
  agreement(a, b);
  const base = { method: 'paired-team percentile bootstrap', level: 0.95, seed };
  if (a.length < 5) {
    return {
      ...base,
      iterations: 0,
      intervals: null,
      warning: 'Fewer than five teams: intervals withheld. More representative teams are needed.',
    };
  }
  const random = seededRandom(seed);
  const samples: Record<MetricName, number[]> = {
    meanAbsoluteError: [],
    meanSignedDifference: [],
    exactAgreement: [],
    quadraticWeightedKappa: [],
  };
  for (let run = 0; run < iterations; run++) {
    const x: number[] = [];
    const y: number[] = [];
    for (let i = 0; i < a.length; i++) {
      const index = Math.floor(random() * a.length);
      x.push(a[index]);
      y.push(b[index]);
    }
    const result = agreement(x, y);
    for (const key of METRICS) {
      const value = result[key];
      if (value !== null) samples[key].push(value);
    }
  }
  const interval = (values: number[]): Interval => {
    values.sort((p, q) => p - q);
    const usable = values.length >= iterations * 0.95;
    return {
      lower: usable ? percentile(values, 0.025) : null,
      upper: usable ? percentile(values, 0.975) : null,
      validReplicates: values.length,
      undefinedReplicates: iterations - values.length,
    };
  };
  const intervals = {
    meanAbsoluteError: interval(samples.meanAbsoluteError),
    meanSignedDifference: interval(samples.meanSignedDifference),
    exactAgreement: interval(samples.exactAgreement),
    quadraticWeightedKappa: interval(samples.quadraticWeightedKappa),
  };
  return { ...base, iterations, intervals, warning: BOOTSTRAP_WARNING };
}

export interface CriterionAgreement extends Agreement {
  uncertainty: BootstrapResult | { intervals: null; warning: string };
}

export interface Repeatability {
  team: string;
  criterion: string;
  runs: number;
  mean: number;
  min: number;
  max: number;
  sampleSD: number;
}

export interface SensitivityRow {
  team: string;
  totals: { scenario: string; score: number }[];
  range: number;
}

export interface AnalysisResult {
  agreement: Record<string, CriterionAgreement>;
  repeatability: Repeatability[];
  sensitivity: SensitivityRow[] | null;
  limitations: string[];
}

function checkUniquePairs(pairs: Pair[]): void {
  const seen = new Set<string>();
  for (const row of pairs) {
    const key = JSON.stringify([row.team, row.criterion]);
    if (seen.has(key)) fail('analysis_invalid', 'Duplicate team/criterion calibration pair');
    seen.add(key);
  }
}

function repeatability(rows: z.infer<typeof Dataset>['repeats']): Repeatability[] {
  return rows.map((r) => {
    const mean = r.ratings.reduce((a, b) => a + b, 0) / r.ratings.length;
    const variance = r.ratings.reduce((s, x) => s + (x - mean) ** 2, 0) / (r.ratings.length - 1);
    return {
      team: r.team,
      criterion: r.criterion,
      runs: r.ratings.length,
      mean,
      min: Math.min(...r.ratings),
      max: Math.max(...r.ratings),
      sampleSD: Math.sqrt(variance),
    };
  });
}

function sensitivity(s: NonNullable<z.infer<typeof Dataset>['sensitivity']>): SensitivityRow[] {
  const duplicate =
    new Set(s.criteria).size !== s.criteria.length ||
    new Set(s.teams.map((x) => x.team)).size !== s.teams.length ||
    new Set(s.scenarios.map((x) => x.name)).size !== s.scenarios.length;
  if (duplicate) fail('analysis_invalid', 'Duplicate sensitivity IDs');
  for (const t of s.teams) {
    if (t.ratings.length !== s.criteria.length) fail('analysis_invalid', 'Rating vector mismatch');
  }
  for (const w of s.scenarios) {
    const sum = w.weights.reduce((a, b) => a + b, 0);
    if (w.weights.length !== s.criteria.length || Math.abs(sum - 100) > 1e-8) {
      fail('analysis_invalid', 'Scenario weights must sum to 100');
    }
  }
  return s.teams.map((t) => {
    const totals = s.scenarios.map((w) => ({
      scenario: w.name,
      score: weightedTotal(t.ratings, w.weights),
    }));
    const scores = totals.map((x) => x.score);
    return { team: t.team, totals, range: Math.max(...scores) - Math.min(...scores) };
  });
}

export function analyze(input: unknown): AnalysisResult {
  const parsed = Dataset.safeParse(input);
  if (!parsed.success) fail('analysis_invalid', 'Analysis input does not match the schema');
  const data = parsed.data;
  checkUniquePairs(data.pairs);
  const criteria = [...new Set(data.pairs.map((x) => x.criterion))];
  const byCriterion = criteria.map((c): [string, CriterionAgreement] => {
    const rows = data.pairs.filter((x) => x.criterion === c);
    const a = rows.map((x) => x.human);
    const b = rows.map((x) => x.agent);
    const uncertainty = bootstrapAgreement(a, b, data.bootstrap.iterations, data.bootstrap.seed);
    return [c, { ...agreement(a, b), uncertainty }];
  });
  return {
    agreement: Object.fromEntries(byCriterion),
    repeatability: repeatability(data.repeats),
    sensitivity: data.sensitivity ? sensitivity(data.sensitivity) : null,
    limitations: [
      'Descriptive diagnostics only; no validated cutoff or success probability.',
      'Kappa is undefined when expected disagreement is zero. Small samples may be unstable.',
      'Repeated model runs are not independent teams. Intervals resample paired teams ' +
        'separately for each criterion; no pooled or simultaneous inference is made.',
    ],
  };
}
