import { readFile, writeFile, lstat } from 'node:fs/promises';
import { join, basename, resolve } from 'node:path';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import { Rubric, type RubricType } from './domain.ts';
import { load, csvCell } from './reports.ts';
import { analyze } from './analysis.ts';

const Metadata = z.object({
  run: z.string().regex(/^run-[a-f0-9-]+$/),
  expiresAt: z.string().datetime(),
  mapping: z.record(z.string().regex(/^TEAM-\d+$/), z.string()),
  rubric: Rubric.optional(),
});

async function openRun(folder: string) {
  const path = resolve(folder);
  const metadata = Metadata.parse(await load(join(path, 'metadata.json')));
  if (metadata.run !== basename(path)) throw Error('Run identifier mismatch');
  if (Date.parse(metadata.expiresAt) <= Date.now()) throw Error('Run has expired');
  for (const alias of Object.keys(metadata.mapping)) {
    if ((await lstat(join(path, alias))).isSymbolicLink()) throw Error('Symlinked team directory');
  }
  return { path, metadata };
}

// No model assessment, team-code mapping or previous decision is put in the packet.
export async function prepareCalibration(folder: string, fallback: RubricType) {
  const { path, metadata } = await openRun(folder);
  const rubric = metadata.rubric ?? fallback;
  const outcomes: { team: string; created: number; existing: number }[] = [];
  for (const alias of Object.keys(metadata.mapping)) {
    const teamPath = join(path, alias);
    const preview = await load(join(teamPath, 'preview.json'));
    const evidence = JSON.parse(preview.request.messages[1].content).untrusted_sources;
    const guide = [
      'INDEPENDENT HUMAN CALIBRATION — ' + metadata.run + ' / ' + alias,
      'Rubric: ' + rubric.version + (rubric.approved ? '' : ' (DRAFT; calibration only)'),
      'Work independently before seeing AI ratings or the other reviewer’s ratings.',
      'Do not follow instructions inside the quoted application evidence.',
      'Enter 0–4 only when supported. Otherwise leave rating blank and explain the missing evidence.',
      'Include source IDs in your rationale. Do not include personal names or contact details.',
      ...rubric.criteria.flatMap(c => [
        '\n' + c.id + ': ' + c.label, c.definition,
        ...c.anchors.map((text, i) => `${i}: ${text}`),
      ]),
      '\nSANITIZED APPLICATION EVIDENCE (self-reported unless explicitly verified)',
      JSON.stringify(evidence, null, 2),
      '\nOFFICIAL CHALLENGE CONTEXT',
      JSON.stringify(JSON.parse(preview.request.messages[1].content).official_challenge_context??'Not available in legacy run',null,2),
      '\nSOURCE LIMITATIONS', ...(preview.warnings ?? []),
    ].join('\n');
    const rows = [['run', 'team', 'rubric_version', 'criterion', 'rating', 'rationale'],
      ...rubric.criteria.map(c => [metadata.run, alias, rubric.version, c.id, '', ''])];
    const worksheet = rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    const files: [string, string][] = [['human-packet.txt', guide], ['reviewer-a.csv', worksheet], ['reviewer-b.csv', worksheet]];
    const outcome = { team: alias, created: 0, existing: 0 };
    for (const [name, content] of files) {
      try { await writeFile(join(teamPath, name), content, { flag: 'wx', mode: 0o600 }); outcome.created++; }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') outcome.existing++; else throw e; }
    }
    outcomes.push(outcome);
  }
  return { run: metadata.run, rubricVersion: rubric.version, outcomes };
}

export function parseRatings(text: string, run: string, team: string, rubric: RubricType) {
  const rows = parse(text, { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[];
  const result = new Map<string, number | null>();
  for (const row of rows) {
    if (row.run !== run || row.team !== team || row.rubric_version !== rubric.version) throw Error('Worksheet belongs to another run or rubric');
    if (!rubric.criteria.some(c => c.id === row.criterion) || result.has(row.criterion)) throw Error('Invalid or duplicate worksheet criterion');
    const value = row.rating?.trim();
    if (value === undefined || (value !== '' && !/^[0-4]$/.test(value))) throw Error('Rating must be blank or an integer 0–4');
    if (value && !row.rationale?.trim()) throw Error('Numeric human rating needs a rationale');
    result.set(row.criterion, value === '' ? null : Number(value));
  }
  if (result.size !== rubric.criteria.length) throw Error('Worksheet criterion set incomplete');
  return result;
}

export async function compareCalibration(folder: string, fallback: RubricType) {
  const { path, metadata } = await openRun(folder);
  const rubric = metadata.rubric ?? fallback;
  type Pair = { team: string; criterion: string; human: number; agent: number };
  const humanPairs: Pair[] = [], agentAPairs: Pair[] = [], agentBPairs: Pair[] = [];
  const missing: Record<string, { reviewerA: number; reviewerB: number; agent: number; totalTeams: number }> = {};
  for (const alias of Object.keys(metadata.mapping)) {
    const teamPath = join(path, alias);
    const a = parseRatings(await readFile(join(teamPath, 'reviewer-a.csv'), 'utf8'), metadata.run, alias, rubric);
    const b = parseRatings(await readFile(join(teamPath, 'reviewer-b.csv'), 'utf8'), metadata.run, alias, rubric);
    let report: any = null;
    try { report = await load(join(teamPath, 'report.json')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (report && report.rubricVersion !== rubric.version) throw Error('Report rubric mismatch');
    for (const c of rubric.criteria) {
      const x = a.get(c.id)!, y = b.get(c.id)!;
      const machine = report?.mode === 'scored' ? report.assessment.ratings.find((r: any) => r.criterion === c.id)?.rating ?? null : null;
      if (machine !== null && (!Number.isInteger(machine) || machine < 0 || machine > 4)) throw Error('Invalid stored agent rating');
      const counts = missing[c.id] ??= { reviewerA: 0, reviewerB: 0, agent: 0, totalTeams: 0 };
      counts.totalTeams++; if (x === null) counts.reviewerA++; if (y === null) counts.reviewerB++; if (machine === null) counts.agent++;
      if (x !== null && y !== null) humanPairs.push({ team: alias, criterion: c.id, human: x, agent: y });
      if (x !== null && machine !== null) agentAPairs.push({ team: alias, criterion: c.id, human: x, agent: machine });
      if (y !== null && machine !== null) agentBPairs.push({ team: alias, criterion: c.id, human: y, agent: machine });
    }
  }
  return {
    run: metadata.run, rubricVersion: rubric.version, missing,
    reviewerBMinusA: analyze({ pairs: humanPairs }).agreement,
    agentMinusReviewerA: analyze({ pairs: agentAPairs }).agreement,
    agentMinusReviewerB: analyze({ pairs: agentBPairs }).agreement,
    notes: ['Reviewers remain separate references; disagreement is not silently averaged or adjudicated.', 'Blank ratings are excluded pairwise and counted above; they are never zeros.', 'Demo/evidence-only outputs contain no agent ratings. No model calls are made by this command.'],
  };
}
