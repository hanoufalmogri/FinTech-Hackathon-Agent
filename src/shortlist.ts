/**
 * Ranks scored teams and proposes a shortlist for organisers to finalise.
 *
 * The tool never accepts, rejects or contacts anyone. It writes a CSV where organisers
 * record their own decision and reason for every team.
 *
 * TIE RULE (documented in docs/SHORTLIST.md):
 *   1. Higher total score.
 *   2. Then higher weighted points on each criterion in `tieBreakOrder`, in that order.
 *   3. Teams still equal share the same rank and are flagged `unresolved_tie` for people.
 * Identity, alias, registration order and answer language are never used. Rows inside an
 * unresolved tie are listed by input hash only so the file is stable; that order means nothing.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { UNCLEAR_RELEVANCE_REASON } from './challenges.ts';
import { fail } from './core/errors.ts';
import { csvTable, load, loadMetadata, privateDir, saveAtomic } from './core/reports.ts';
import { Rubric, type RubricType } from './domain.ts';
import { StoredReport, type StoredReportType } from './report.ts';

const Limits = z
  .object({ min: z.number().int().min(0).nullable(), max: z.number().int().min(0).nullable() })
  .strict();

export const ShortlistConfig = z
  .object({
    version: z.string().min(1),
    target: z.number().int().positive(),
    bands: z
      .object({
        clearlyIn: z.number().int().min(0).nullable(),
        borderline: z.number().int().min(1).nullable(),
      })
      .strict(),
    tieBreakOrder: z.array(z.string()),
    quotas: z
      .object({
        tracks: z.record(z.string(), Limits).default({}),
        challenges: z.record(z.string(), Limits).default({}),
      })
      .strict(),
    weightRanges: z.record(z.string(), z.object({ min: z.number(), max: z.number() })).default({}),
  })
  .strict();

export type ShortlistConfigType = z.infer<typeof ShortlistConfig>;

export type Band = 'clearly_in' | 'borderline' | 'clearly_out';

export interface RankedTeam {
  alias: string;
  rank: number;
  score: number;
  points: Record<string, number>;
  band: Band;
  unresolvedTie: boolean;
  proposed: boolean;
  quotaNote: string;
  track: number | null;
  challenge: string | null;
  language: string;
  report: StoredReportType;
}

export interface ReviewItem {
  alias: string;
  reason: string;
}

export type Spread = Record<'tracks' | 'challenges' | 'languages', Record<string, number>>;

export interface ShortlistResult {
  ranked: RankedTeam[];
  needsHumanReview: ReviewItem[];
  /** Always reported: proposed teams, and all scored teams for comparison. */
  spread: { proposed: Spread; allScored: Spread };
  /** Quota minimums the proposal could not meet (e.g. too few eligible teams in a group). */
  unmetQuotas: string[];
}

// ---------------------------------------------------------------------------------------
// Pure ranking logic
// ---------------------------------------------------------------------------------------

function pointsOf(report: StoredReportType): Record<string, number> {
  return Object.fromEntries((report.criterionScores ?? []).map((c) => [c.criterion, c.points]));
}

/** Negative when `a` ranks above `b`; 0 when tied under the documented rule. */
export function compareTeams(
  a: { score: number; points: Record<string, number> },
  b: { score: number; points: Record<string, number> },
  tieBreakOrder: readonly string[],
): number {
  if (a.score !== b.score) return b.score - a.score;
  for (const criterion of tieBreakOrder) {
    const diff = (b.points[criterion] ?? 0) - (a.points[criterion] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function bandFor(rank: number, config: ShortlistConfigType): Band {
  const { clearlyIn, borderline } = config.bands;
  if (clearlyIn === null || borderline === null) fail('usage', 'Band sizes are not set');
  if (rank <= clearlyIn) return 'clearly_in';
  if (rank <= clearlyIn + borderline) return 'borderline';
  return 'clearly_out';
}

function checkBands(config: ShortlistConfigType): void {
  const { clearlyIn, borderline } = config.bands;
  if (clearlyIn === null || borderline === null) {
    fail('usage', 'Set bands.clearlyIn and bands.borderline in the shortlist config first.');
  }
  if (!(clearlyIn < config.target && config.target <= clearlyIn + borderline)) {
    fail('usage', 'The borderline band must contain the target place (e.g. the 200th).');
  }
}

/** Competition ranking (1, 2, 2, 4): tied teams share a rank. */
function assignRanks(
  sorted: { score: number; points: Record<string, number> }[],
  order: readonly string[],
): { ranks: number[]; tied: boolean[] } {
  const ranks: number[] = [];
  const tied = sorted.map(() => false);
  sorted.forEach((team, i) => {
    const sameAsPrevious = i > 0 && compareTeams(sorted[i - 1], team, order) === 0;
    ranks.push(sameAsPrevious ? ranks[i - 1] : i + 1);
    if (sameAsPrevious) {
      tied[i] = true;
      tied[i - 1] = true;
    }
  });
  return { ranks, tied };
}

type Limit = z.infer<typeof Limits>;

function groupLimits(team: RankedTeam, config: ShortlistConfigType): [string, Limit][] {
  const limits: [string, Limit][] = [];
  const track = team.track === null ? undefined : config.quotas.tracks[String(team.track)];
  if (track) limits.push([`track ${String(team.track)}`, track]);
  const challenge = team.challenge === null ? undefined : config.quotas.challenges[team.challenge];
  if (challenge) limits.push([`challenge ${team.challenge ?? ''}`, challenge]);
  return limits;
}

function countIn(ranked: RankedTeam[], group: string, config: ShortlistConfigType): number {
  return ranked.filter((t) => t.proposed && groupLimits(t, config).some(([g]) => g === group))
    .length;
}

/**
 * Proposes `target` teams in rank order. Maximums skip a team whose group is full; minimums
 * then swap in the best-ranked missing teams for the lowest-ranked proposed teams whose
 * groups can spare one. Every adjustment is written into `quotaNote`.
 */
export function applyQuotas(ranked: RankedTeam[], config: ShortlistConfigType): string[] {
  for (const team of ranked) {
    const proposedCount = ranked.filter((t) => t.proposed).length;
    if (proposedCount >= config.target) break;
    const full = groupLimits(team, config).find(
      ([group, limit]) => limit.max !== null && countIn(ranked, group, config) >= limit.max,
    );
    if (full) team.quotaNote = `skipped: ${full[0]} maximum reached`;
    else team.proposed = true;
  }
  const unmet: string[] = [];
  const groups = new Map<string, Limit>();
  for (const team of ranked) for (const [g, l] of groupLimits(team, config)) groups.set(g, l);
  for (const [group, limit] of groups) {
    if (limit.min === null) continue;
    while (countIn(ranked, group, config) < limit.min) {
      const candidate = ranked.find(
        (t) => !t.proposed && groupLimits(t, config).some(([g]) => g === group),
      );
      const removable = [...ranked].reverse().find((t) => {
        if (!t.proposed) return false;
        return groupLimits(t, config).every(
          ([g, l]) => g === group || l.min === null || countIn(ranked, g, config) > l.min,
        );
      });
      if (!candidate || !removable) {
        unmet.push(`${group} minimum ${String(limit.min)} not met`);
        break;
      }
      candidate.proposed = true;
      candidate.quotaNote = `added: ${group} minimum`;
      removable.proposed = false;
      removable.quotaNote = `removed to meet ${group} minimum`;
    }
  }
  return unmet;
}

function spreadOf(teams: RankedTeam[]): Spread {
  const tally = (key: (t: RankedTeam) => string): Record<string, number> => {
    const counts: Record<string, number> = {};
    for (const t of teams) counts[key(t)] = (counts[key(t)] ?? 0) + 1;
    return counts;
  };
  return {
    tracks: tally((t) => (t.track === null ? 'unknown' : String(t.track))),
    challenges: tally((t) => t.challenge ?? 'unknown'),
    languages: tally((t) => t.language),
  };
}

export function rankTeams(
  reports: StoredReportType[],
  config: ShortlistConfigType,
): { ranked: RankedTeam[]; unscorable: ReviewItem[]; unmetQuotas: string[] } {
  checkBands(config);
  const unscorable: ReviewItem[] = [];
  const scored = reports.filter((r) => {
    if (r.mode === 'scored' && r.score !== null && r.criterionScores) return true;
    const unclear = r.assessment.challengeFit?.status === 'needs_clarification';
    const reason = unclear
      ? UNCLEAR_RELEVANCE_REASON
      : 'not_scorable: a required criterion is unassessed';
    unscorable.push({ alias: r.team, reason });
    return false;
  });
  const teams = scored
    .map((report) => ({ report, score: report.score ?? 0, points: pointsOf(report) }))
    .sort(
      (a, b) =>
        compareTeams(a, b, config.tieBreakOrder) ||
        a.report.inputHash.localeCompare(b.report.inputHash),
    );
  const { ranks, tied } = assignRanks(teams, config.tieBreakOrder);
  const ranked = teams.map((t, i): RankedTeam => ({
    alias: t.report.team,
    rank: ranks[i],
    score: t.score,
    points: t.points,
    band: bandFor(ranks[i], config),
    unresolvedTie: tied[i],
    proposed: false,
    quotaNote: '',
    track: t.report.track,
    challenge: t.report.primaryChallenge,
    language: t.report.language,
    report: t.report,
  }));
  const unmetQuotas = applyQuotas(ranked, config);
  return { ranked, unscorable, unmetQuotas };
}

export function shortlist(
  reports: StoredReportType[],
  importReview: ReviewItem[],
  config: ShortlistConfigType,
): ShortlistResult {
  const { ranked, unscorable, unmetQuotas } = rankTeams(reports, config);
  const tiesAtCut = ranked
    .filter((t) => t.unresolvedTie && t.band === 'borderline')
    .map((t) => ({ alias: t.alias, reason: 'unresolved_tie in the borderline band' }));
  return {
    ranked,
    needsHumanReview: [...importReview, ...unscorable, ...tiesAtCut],
    spread: { proposed: spreadOf(ranked.filter((t) => t.proposed)), allScored: spreadOf(ranked) },
    unmetQuotas,
  };
}

// ---------------------------------------------------------------------------------------
// Decision record: what an organiser needs to explain a result
// ---------------------------------------------------------------------------------------

export function plainSummary(team: RankedTeam, total: number, config: ShortlistConfigType): string {
  const lines = [
    `Ranked ${String(team.rank)} of ${String(total)} scored teams with ${String(team.score)}/100.`,
    `The provisional cut is place ${String(config.target)}; this team is in the ` +
      `"${team.band.replace('_', ' ')}" band and was ${team.proposed ? '' : 'not '}proposed.`,
  ];
  if (team.quotaNote) lines.push(`Quota: ${team.quotaNote}.`);
  if (team.unresolvedTie) lines.push('It is tied with another team; organisers decide the order.');
  for (const r of team.report.assessment.ratings) {
    const rating = r.rating === null ? 'not assessed' : `${String(r.rating)}/4`;
    lines.push(`${r.criterion}: ${rating}. ${r.reason}`);
  }
  lines.push('This is the tool’s advisory record. The final decision was made by organisers.');
  return lines.join('\n');
}

export function decisionRecord(
  team: RankedTeam,
  total: number,
  config: ShortlistConfigType,
): Record<string, unknown> {
  const { report } = team;
  return {
    team: team.alias,
    rank: team.rank,
    band: team.band,
    proposed: team.proposed,
    unresolvedTie: team.unresolvedTie,
    quotaNote: team.quotaNote,
    score: team.score,
    criterionScores: report.criterionScores,
    quotesReliedOn: report.assessment.evidence.map((e) => ({ id: e.id, quote: e.quote })),
    versions: {
      run: report.run,
      rubric: report.rubricVersion,
      prompt: report.promptVersion,
      mask: report.maskVersion,
      catalog: report.catalogVersion,
      model: report.model,
      shortlistConfig: config.version,
    },
    plainLanguageSummary: plainSummary(team, total, config),
  };
}

// ---------------------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------------------

async function loadReports(
  runDir: string,
  aliases: string[],
): Promise<{
  reports: StoredReportType[];
  missing: ReviewItem[];
}> {
  const reports: StoredReportType[] = [];
  const missing: ReviewItem[] = [];
  for (const alias of aliases) {
    const files = await readdir(join(runDir, alias)).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [] as string[];
      throw error;
    });
    if (!files.includes('report.json')) {
      missing.push({
        alias,
        reason: files.includes('error.json') ? 'evaluation_failed' : 'no_report',
      });
      continue;
    }
    reports.push(StoredReport.parse(await load(join(runDir, alias, 'report.json'))));
  }
  return { reports, missing };
}

const DECISION_HEADER = [
  'rank',
  'team',
  'score',
  'band',
  'proposed_by_tool',
  'unresolved_tie',
  'quota_note',
  'track',
  'challenge',
  'language',
  'criterion_points',
  'organiser_decision',
  'organiser_reason',
];

export async function runShortlist(
  runDir: string,
  config: ShortlistConfigType,
): Promise<{ folder: string; result: ShortlistResult }> {
  const meta = await loadMetadata(runDir);
  const rubric: RubricType = Rubric.parse(meta.rubric);
  if (!rubric.approved) {
    fail('usage', 'Shortlist refused: the rubric is not approved (approved: false).');
  }
  const importReview = (meta.needsHumanReview ?? []).map((e) => ({
    alias: e.alias,
    reason: e.reasons.join('; '),
  }));
  const flagged = new Set(importReview.map((e) => e.alias));
  const aliases = Object.keys(meta.mapping).filter((a) => !flagged.has(a));
  const { reports, missing } = await loadReports(runDir, aliases);
  const result = shortlist(reports, [...importReview, ...missing], config);

  const folder = join(runDir, `shortlist-${new Date().toISOString().replace(/[:.]/gu, '-')}`);
  await privateDir(folder);
  const rows = result.ranked.map((t) => [
    t.rank,
    t.alias,
    t.score,
    t.band,
    t.proposed ? 'yes' : 'no',
    t.unresolvedTie ? 'yes' : 'no',
    t.quotaNote,
    t.track ?? '',
    t.challenge ?? '',
    t.language,
    JSON.stringify(t.points),
    '',
    '',
  ]);
  await saveAtomic(join(folder, 'decisions.csv'), csvTable([DECISION_HEADER, ...rows]));
  await saveAtomic(
    join(folder, 'needs-human-review.csv'),
    csvTable([
      ['team', 'reason', 'organiser_decision', 'organiser_reason'],
      ...result.needsHumanReview.map((r) => [r.alias, r.reason, '', '']),
    ]),
  );
  const records = result.ranked.map((t) => decisionRecord(t, result.ranked.length, config));
  await saveAtomic(join(folder, 'decision-records.json'), `${JSON.stringify(records, null, 2)}\n`);
  const summary = {
    config,
    spread: result.spread,
    unmetQuotas: result.unmetQuotas,
    rubricVersion: rubric.version,
    run: meta.run,
  };
  await saveAtomic(join(folder, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  return { folder, result };
}
