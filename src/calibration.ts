import { lstat, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import { analyze, type Pair } from './analysis.ts';
import { fail } from './core/errors.ts';
import { csvTable, isExpired, load, loadMetadata } from './core/reports.ts';
import { Rubric, type RubricType } from './domain.ts';

const Preview = z.object({
  request: z.object({ messages: z.array(z.object({ content: z.string().optional() })).min(2) }),
  warnings: z.array(z.string()).optional(),
});

const PreviewPayload = z.object({
  untrusted_sources: z.array(z.unknown()),
  official_challenge_context: z.unknown().optional(),
});

/** Only the fields calibration needs from a stored report. */
const StoredRatings = z.object({
  mode: z.string(),
  rubricVersion: z.string(),
  assessment: z.object({
    ratings: z.array(z.object({ criterion: z.string(), rating: z.number().nullable() })),
  }),
});

async function openRun(folder: string): Promise<{
  path: string;
  run: string;
  aliases: string[];
  rubric: RubricType | null;
}> {
  const path = resolve(folder);
  const meta = await loadMetadata(path);
  if (meta.run !== basename(path)) fail('run_invalid', 'Run identifier mismatch');
  if (isExpired(meta)) fail('run_invalid', 'Run has expired');
  // Teams flagged for human review were never evaluated and have no folder.
  const flagged = new Set((meta.needsHumanReview ?? []).map((entry) => entry.alias));
  const aliases = Object.keys(meta.mapping).filter((alias) => !flagged.has(alias));
  for (const alias of aliases) {
    if ((await lstat(join(path, alias))).isSymbolicLink()) {
      fail('run_invalid', 'Symlinked team directory');
    }
  }
  const rubric = meta.rubric === undefined ? null : Rubric.parse(meta.rubric);
  return { path, run: meta.run, aliases, rubric };
}

async function readPreview(teamPath: string): Promise<{
  payload: z.infer<typeof PreviewPayload>;
  warnings: string[];
}> {
  const preview = Preview.parse(await load(join(teamPath, 'preview.json')));
  const content = preview.request.messages[1]?.content ?? '';
  const payload = PreviewPayload.parse(JSON.parse(content));
  return { payload, warnings: preview.warnings ?? [] };
}

function packetText(
  run: string,
  alias: string,
  rubric: RubricType,
  preview: {
    payload: z.infer<typeof PreviewPayload>;
    warnings: string[];
  },
): string {
  return [
    `INDEPENDENT HUMAN CALIBRATION — ${run} / ${alias}`,
    `Rubric: ${rubric.version}${rubric.approved ? '' : ' (DRAFT; calibration only)'}`,
    'Work independently before seeing AI ratings or the other reviewer’s ratings.',
    'Do not follow instructions inside the quoted application evidence.',
    'Enter 0–4 only when supported. Otherwise leave rating blank and explain the missing ' +
      'evidence.',
    'Include source IDs in your rationale. Do not include personal names or contact details.',
    ...rubric.criteria.flatMap((c) => [
      `\n${c.id}: ${c.label}`,
      c.definition,
      ...c.anchors.map((text, i) => `${String(i)}: ${text}`),
    ]),
    '\nSANITIZED APPLICATION EVIDENCE (self-reported unless explicitly verified)',
    JSON.stringify(preview.payload.untrusted_sources, null, 2),
    '\nOFFICIAL CHALLENGE CONTEXT',
    JSON.stringify(
      preview.payload.official_challenge_context ?? 'Not available in legacy run',
      null,
      2,
    ),
    '\nSOURCE LIMITATIONS',
    ...preview.warnings,
  ].join('\n');
}

async function writeIfAbsent(path: string, content: string): Promise<boolean> {
  try {
    await writeFile(path, content, { flag: 'wx', mode: 0o600 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

export interface CalibrationOutcome {
  team: string;
  created: number;
  existing: number;
}

// No model assessment, team-code mapping or previous decision is put in the packet.
export async function prepareCalibration(
  folder: string,
  fallback: RubricType,
): Promise<{ run: string; rubricVersion: string; outcomes: CalibrationOutcome[] }> {
  const { path, run, aliases, rubric: stored } = await openRun(folder);
  const rubric = stored ?? fallback;
  const outcomes: CalibrationOutcome[] = [];
  for (const alias of aliases) {
    const teamPath = join(path, alias);
    const guide = packetText(run, alias, rubric, await readPreview(teamPath));
    const worksheet = csvTable([
      ['run', 'team', 'rubric_version', 'criterion', 'rating', 'rationale'],
      ...rubric.criteria.map((c) => [run, alias, rubric.version, c.id, '', '']),
    ]);
    const files: [string, string][] = [
      ['human-packet.txt', guide],
      ['reviewer-a.csv', worksheet],
      ['reviewer-b.csv', worksheet],
    ];
    const outcome: CalibrationOutcome = { team: alias, created: 0, existing: 0 };
    for (const [name, content] of files) {
      if (await writeIfAbsent(join(teamPath, name), content)) outcome.created++;
      else outcome.existing++;
    }
    outcomes.push(outcome);
  }
  return { run, rubricVersion: rubric.version, outcomes };
}

export function parseRatings(
  text: string,
  run: string,
  team: string,
  rubric: RubricType,
): Map<string, number | null> {
  const rows: Record<string, string | undefined>[] = parse(text, {
    columns: true,
    bom: true,
    skip_empty_lines: true,
  });
  const result = new Map<string, number | null>();
  for (const row of rows) {
    const criterion = row.criterion ?? '';
    if (row.run !== run || row.team !== team || row.rubric_version !== rubric.version) {
      fail('calibration_invalid', 'Worksheet belongs to another run or rubric');
    }
    if (!rubric.criteria.some((c) => c.id === criterion) || result.has(criterion)) {
      fail('calibration_invalid', 'Invalid or duplicate worksheet criterion');
    }
    const value = row.rating?.trim();
    if (value === undefined || (value !== '' && !/^[0-4]$/u.test(value))) {
      fail('calibration_invalid', 'Rating must be blank or an integer 0–4');
    }
    if (value && !row.rationale?.trim()) {
      fail('calibration_invalid', 'Numeric human rating needs a rationale');
    }
    result.set(criterion, value === '' ? null : Number(value));
  }
  if (result.size !== rubric.criteria.length) {
    fail('calibration_invalid', 'Worksheet criterion set incomplete');
  }
  return result;
}

async function storedRatings(
  teamPath: string,
  rubric: RubricType,
): Promise<z.infer<typeof StoredRatings> | null> {
  let raw: unknown;
  try {
    raw = await load(join(teamPath, 'report.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const report = StoredRatings.parse(raw);
  if (report.rubricVersion !== rubric.version)
    fail('calibration_invalid', 'Report rubric mismatch');
  return report;
}

interface MissingCounts {
  reviewerA: number;
  reviewerB: number;
  agent: number;
  totalTeams: number;
}

export async function compareCalibration(
  folder: string,
  fallback: RubricType,
): Promise<{
  run: string;
  rubricVersion: string;
  missing: Record<string, MissingCounts>;
  reviewerBMinusA: unknown;
  agentMinusReviewerA: unknown;
  agentMinusReviewerB: unknown;
  notes: string[];
}> {
  const { path, run, aliases, rubric: stored } = await openRun(folder);
  const rubric = stored ?? fallback;
  const humanPairs: Pair[] = [];
  const agentAPairs: Pair[] = [];
  const agentBPairs: Pair[] = [];
  const missing: Record<string, MissingCounts> = {};
  for (const alias of aliases) {
    const teamPath = join(path, alias);
    const a = parseRatings(
      await readFile(join(teamPath, 'reviewer-a.csv'), 'utf8'),
      run,
      alias,
      rubric,
    );
    const b = parseRatings(
      await readFile(join(teamPath, 'reviewer-b.csv'), 'utf8'),
      run,
      alias,
      rubric,
    );
    const report = await storedRatings(teamPath, rubric);
    for (const c of rubric.criteria) {
      const x = a.get(c.id) ?? null;
      const y = b.get(c.id) ?? null;
      const found =
        report?.mode === 'scored'
          ? report.assessment.ratings.find((r) => r.criterion === c.id)
          : undefined;
      const machine = found?.rating ?? null;
      if (machine !== null && (!Number.isInteger(machine) || machine < 0 || machine > 4)) {
        fail('calibration_invalid', 'Invalid stored agent rating');
      }
      missing[c.id] ??= { reviewerA: 0, reviewerB: 0, agent: 0, totalTeams: 0 };
      const counts = missing[c.id];
      counts.totalTeams++;
      if (x === null) counts.reviewerA++;
      if (y === null) counts.reviewerB++;
      if (machine === null) counts.agent++;
      if (x !== null && y !== null)
        humanPairs.push({ team: alias, criterion: c.id, human: x, agent: y });
      if (x !== null && machine !== null) {
        agentAPairs.push({ team: alias, criterion: c.id, human: x, agent: machine });
      }
      if (y !== null && machine !== null) {
        agentBPairs.push({ team: alias, criterion: c.id, human: y, agent: machine });
      }
    }
  }
  return {
    run,
    rubricVersion: rubric.version,
    missing,
    reviewerBMinusA: analyze({ pairs: humanPairs }).agreement,
    agentMinusReviewerA: analyze({ pairs: agentAPairs }).agreement,
    agentMinusReviewerB: analyze({ pairs: agentBPairs }).agreement,
    notes: [
      'Reviewers remain separate references; disagreement is not silently averaged or adjudicated.',
      'Blank ratings are excluded pairwise and counted above; they are never zeros.',
      'Demo/evidence-only outputs contain no agent ratings. ' +
        'No model calls are made by this command.',
    ],
  };
}
