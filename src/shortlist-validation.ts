/**
 * Offline checks of a proposed shortlist. No model calls. Inputs are saved scored reports
 * and the organisers' own independent shortlist.
 */
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { fail } from './core/errors.ts';
import { load, loadMetadata } from './core/reports.ts';
import { StoredReport, type StoredReportType } from './report.ts';
import { compareTeams } from './shortlist.ts';

interface Scored {
  key: string;
  alias: string;
  score: number;
  points: Record<string, number>;
  ratings: Record<string, number>;
}

function toScored(report: StoredReportType): Scored | null {
  if (report.mode !== 'scored' || report.score === null || !report.criterionScores) return null;
  const cs = report.criterionScores;
  return {
    key: report.inputHash,
    alias: report.team,
    score: report.score,
    points: Object.fromEntries(cs.map((c) => [c.criterion, c.points])),
    ratings: Object.fromEntries(cs.map((c) => [c.criterion, c.rating])),
  };
}

/** Keys of teams at rank ≤ target. Tied teams at the cut all count as in. */
export function topSet(teams: Scored[], target: number, order: readonly string[]): Set<string> {
  const sorted = [...teams].sort((a, b) => compareTeams(a, b, order));
  const inside = new Set<string>();
  sorted.forEach((team, i) => {
    const previous = sorted[i - 1];
    const tiedWithPrevious = i > 0 && compareTeams(previous, team, order) === 0;
    if (i < target || (tiedWithPrevious && inside.has(previous.key))) inside.add(team.key);
  });
  return inside;
}

export function overlap(
  toolTop: ReadonlySet<string>,
  organiser: ReadonlySet<string>,
): { shared: number; toolOnly: number; organiserOnly: number; overlapShare: number | null } {
  const shared = [...toolTop].filter((x) => organiser.has(x)).length;
  return {
    shared,
    toolOnly: toolTop.size - shared,
    organiserOnly: organiser.size - shared,
    overlapShare: organiser.size ? shared / organiser.size : null,
  };
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

/**
 * Samples weights uniformly inside each criterion's documented range, rescales them to sum
 * to 100, recomputes totals and counts teams whose side of the cut changes.
 */
export function weightSensitivity(
  teams: Scored[],
  target: number,
  ranges: Record<string, { min: number; max: number }>,
  samples: number,
  seed: number,
): { samples: number; teamsThatChangeSide: string[]; meanChangesPerSample: number } {
  const criteria = Object.keys(ranges);
  if (!criteria.length) fail('benchmark_invalid', 'weightRanges must list every criterion');
  const base = topSet(teams, target, []);
  const random = seeded(seed);
  const changed = new Set<string>();
  let totalChanges = 0;
  for (let s = 0; s < samples; s++) {
    const raw = criteria.map((c) => ranges[c].min + random() * (ranges[c].max - ranges[c].min));
    const sum = raw.reduce((a, b) => a + b, 0);
    const weights = raw.map((w) => (w * 100) / sum);
    const rescored = teams.map((t) => ({
      ...t,
      score: criteria.reduce((acc, c, i) => acc + ((t.ratings[c] ?? 0) * weights[i]) / 4, 0),
      points: {},
    }));
    const side = topSet(rescored, target, []);
    for (const t of teams) {
      if (base.has(t.key) !== side.has(t.key)) {
        changed.add(t.alias);
        totalChanges++;
      }
    }
  }
  return {
    samples,
    teamsThatChangeSide: [...changed].sort(),
    meanChangesPerSample: samples ? totalChanges / samples : 0,
  };
}

/** Teams (matched by input hash) whose side of the cut differs from the first run. */
export function repeatRunChanges(
  runs: Scored[][],
  target: number,
  order: readonly string[],
): { comparedRuns: number; teamsThatChangeSide: string[]; unmatched: number } {
  const [first, ...rest] = runs;
  const base = topSet(first, target, order);
  const changed = new Set<string>();
  let unmatched = 0;
  for (const run of rest) {
    const side = topSet(run, target, order);
    const keys = new Set(run.map((t) => t.key));
    for (const t of first) {
      if (!keys.has(t.key)) unmatched++;
      else if (base.has(t.key) !== side.has(t.key)) changed.add(t.alias);
    }
  }
  return { comparedRuns: rest.length, teamsThatChangeSide: [...changed].sort(), unmatched };
}

const ValidationInput = z
  .object({
    runs: z.array(z.string()).min(1),
    target: z.number().int().positive(),
    tieBreakOrder: z.array(z.string()).default([]),
    organiserShortlist: z.array(z.string()).optional(),
    weightRanges: z.record(z.string(), z.object({ min: z.number(), max: z.number() })),
    samples: z.number().int().min(1).max(10_000).default(500),
    seed: z.number().int().min(1).default(42),
  })
  .strict();

async function scoredRun(runDir: string): Promise<Scored[]> {
  const meta = await loadMetadata(runDir);
  const teams: Scored[] = [];
  for (const alias of Object.keys(meta.mapping)) {
    const files = await readdir(join(runDir, alias)).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [] as string[];
      throw error;
    });
    if (!files.includes('report.json')) continue;
    const scored = toScored(StoredReport.parse(await load(join(runDir, alias, 'report.json'))));
    if (scored) teams.push(scored);
  }
  return teams;
}

export async function validateShortlist(file: string): Promise<Record<string, unknown>> {
  const parsed = ValidationInput.safeParse(await load(file));
  if (!parsed.success) fail('benchmark_invalid', 'Shortlist validation input is invalid');
  const input = parsed.data;
  const runs = await Promise.all(input.runs.map((run) => scoredRun(resolve(run))));
  const [primary] = runs;
  const top = topSet(primary, input.target, input.tieBreakOrder);
  const aliasOf = new Map(primary.map((t) => [t.key, t.alias]));
  const toolTop = new Set([...top].map((key) => aliasOf.get(key) ?? key));
  return {
    target: input.target,
    scoredTeams: primary.length,
    overlapWithOrganisers: input.organiserShortlist
      ? overlap(toolTop, new Set(input.organiserShortlist))
      : 'No organiser shortlist supplied.',
    weightSensitivity: weightSensitivity(
      primary,
      input.target,
      input.weightRanges,
      input.samples,
      input.seed,
    ),
    repeatRuns: runs.length > 1 ? repeatRunChanges(runs, input.target, input.tieBreakOrder) : null,
    limitations: [
      'No model calls are made. Results describe saved reports only.',
      'Overlap with one organiser list is not accuracy; organisers can disagree with each other.',
      'Weights are rescaled to sum to 100 after sampling, so they can leave the stated range.',
      'Repeat-run comparison needs identical inputs (same input hash) in every run.',
    ],
  };
}
