import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { analyze } from './analysis.ts';
import { benchmarkTemplate, runBenchmark } from './benchmark.ts';
import { compareCalibration, prepareCalibration } from './calibration.ts';
import { EvaluatorError, fail, reasonOf } from './core/errors.ts';
import {
  csvTable,
  isExpired,
  load,
  loadMetadata,
  privateDir,
  prune,
  removeTeam,
  runFolders,
  safeDataDir,
} from './core/reports.ts';
import { Rubric } from './domain.ts';
import { evaluate, type RunMode } from './pipeline.ts';
import { StoredReport } from './report.ts';
import { runShortlist, ShortlistConfig } from './shortlist.ts';
import { validateShortlist } from './shortlist-validation.ts';

process.umask(0o077);

const { positionals, values: args } = parseArgs({
  allowPositionals: true,
  options: {
    input: { type: 'string' },
    split: { type: 'string' },
    rubric: { type: 'string', default: 'config/rubric.json' },
    config: { type: 'string', default: 'config/shortlist.json' },
    manifest: { type: 'string' },
    resume: { type: 'string' },
    'fetch-github': { type: 'boolean' },
    'include-cvs': { type: 'boolean' },
    'preview-redacted': { type: 'boolean' },
    'evidence-only': { type: 'boolean' },
    demo: { type: 'boolean' },
    'approve-preview': { type: 'string' },
    'allow-model': { type: 'boolean' },
    format: { type: 'string', default: 'csv' },
    team: { type: 'string' },
    help: { type: 'boolean' },
  },
});

const HELP = [
  'evaluate --input FILE (--demo | --preview-redacted | --allow-model --approve-preview HASH)',
  '         [--resume RUN_DIR] [--manifest FILE [--include-cvs] [--fetch-github]]',
  'shortlist --input RUN_DIR [--config config/shortlist.json]   (approved rubric only)',
  'benchmark-shortlist --input VALIDATION.json',
  'analyze --input FILE',
  'calibrate --input RUN_DIR',
  'compare --input RUN_DIR',
  'benchmark-init --input RUN_DIR',
  'benchmark --input BENCHMARK.json --split calibration|holdout',
  'export --format csv',
  'delete-team --team ORIGINAL_CODE',
  'prune',
].join('\n');

function print(value: unknown): void {
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

function required(value: string | undefined, name: string): string {
  if (!value) fail('usage', `${name} is required. Run --help for options.`);
  return value;
}

function runMode(): RunMode {
  if (args.demo) return 'demo';
  if (args['preview-redacted']) return 'preview';
  return 'live';
}

function retentionDays(): number {
  const value = Number(process.env.RETENTION_DAYS ?? (args.demo ? '1' : ''));
  if (!Number.isInteger(value) || value < 1 || value > 365) {
    fail('retention_invalid', 'Set RETENTION_DAYS (1–365) before importing data');
  }
  return value;
}

async function exportCsv(data: string): Promise<string> {
  if (args.format !== 'csv') fail('usage', 'Only CSV is supported');
  const rows: unknown[][] = [
    ['run', 'team_alias', 'mode', 'score', 'assessable_criteria', 'summary', 'generated_at'],
  ];
  let unreadable = 0;
  for (const folder of await runFolders(data)) {
    const meta = await loadMetadata(folder);
    if (isExpired(meta)) continue;
    for (const alias of Object.keys(meta.mapping)) {
      const parsed = StoredReport.safeParse(
        await load(join(folder, alias, 'report.json')).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        }),
      );
      if (!parsed.success) {
        unreadable++;
        continue;
      }
      const r = parsed.data;
      rows.push([
        meta.run,
        alias,
        r.mode,
        r.score ?? '',
        r.assessableCriteria,
        r.assessment.summary,
        r.generatedAt,
      ]);
    }
  }
  if (unreadable) console.error(`${String(unreadable)} team folders had no valid report.`);
  return csvTable(rows);
}

async function runEvaluate(data: string): Promise<void> {
  const summary = await evaluate({
    input: required(args.input, '--input'),
    rubricPath: args.rubric,
    catalogPath: 'config/challenges.json',
    dataDir: data,
    retentionDays: retentionDays(),
    mode: runMode(),
    evidenceOnly: args['evidence-only'] ?? false,
    approvePreview: args['allow-model'] ? args['approve-preview'] : undefined,
    manifest: args.manifest,
    fetchGithub: args['fetch-github'] ?? false,
    includeCvs: args['include-cvs'] ?? false,
    resume: args.resume,
    env: process.env,
    log: (line) => {
      console.error(line);
    },
  });
  const review = summary.needsHumanReview;
  print(
    [
      `${runMode() === 'preview' ? 'Preview' : 'Evaluation'} saved: ${summary.runDir}`,
      `Preview hash: ${summary.previewHash}`,
      `Teams: ${String(summary.teams)}; evaluated: ${String(summary.evaluated)}; ` +
        `already done (resume): ${String(summary.resumedSkipped)}; ` +
        `failed: ${String(summary.failed)}; needs human review: ${String(review.length)}.`,
      ...review.map((r) => `  ${r.alias}: ${r.reasons.join('; ')}`),
      summary.evidenceOnly ? 'Rubric pending/evidence-only: no scores.' : '',
      summary.failed ? `Retry failed teams with --resume ${summary.runDir}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  );
  if (summary.failed) process.exitCode = 1;
}

async function main(): Promise<void> {
  const command = positionals[0];
  if (args.help || !command) {
    print(HELP);
    return;
  }
  switch (command) {
    case 'analyze':
      print(analyze(await load(required(args.input, '--input'))));
      return;
    case 'benchmark-init':
      print(await benchmarkTemplate(required(args.input, '--input')));
      return;
    case 'benchmark': {
      const split = args.split;
      if (split !== 'calibration' && split !== 'holdout') {
        fail('usage', '--split calibration|holdout is required');
      }
      print(await runBenchmark(required(args.input, '--input'), split));
      return;
    }
    case 'benchmark-shortlist':
      print(await validateShortlist(required(args.input, '--input')));
      return;
    case 'calibrate':
    case 'compare': {
      const rubric = Rubric.parse(await load(args.rubric));
      const folder = required(args.input, '--input');
      const run = command === 'calibrate' ? prepareCalibration : compareCalibration;
      print(await run(folder, rubric));
      return;
    }
    case 'shortlist': {
      const config = ShortlistConfig.parse(await load(args.config));
      const { folder, result } = await runShortlist(required(args.input, '--input'), config);
      print(
        `Shortlist files: ${folder}\nRanked: ${String(result.ranked.length)}; ` +
          `needs human review: ${String(result.needsHumanReview.length)}. ` +
          'Organisers record the final decision in decisions.csv.',
      );
      return;
    }
    default:
      break;
  }
  const data = safeDataDir(process.env.DATA_DIR ?? 'data');
  await privateDir(data);
  switch (command) {
    case 'prune':
      print(`Removed ${String(await prune(data))} expired runs.`);
      return;
    case 'delete-team': {
      const count = await removeTeam(data, required(args.team, '--team'));
      print(
        `Removed ${String(count)} stored team entries. External exports and backups are ` +
          'separate.',
      );
      return;
    }
    case 'export':
      process.stdout.write(await exportCsv(data));
      return;
    case 'evaluate':
      await runEvaluate(data);
      return;
    default:
      fail('usage', `Unknown command. Run --help for options.`);
  }
}

main().catch((error: unknown) => {
  const detail =
    error instanceof EvaluatorError
      ? `[${error.code}] ${error.message}`
      : `[${reasonOf(error)}] Check input structure, private DATA_DIR, retention, rubric, ` +
        'provider configuration and preview authorization.';
  console.error(`Command failed ${detail} No raw applicant data is printed.`);
  process.exitCode = 1;
});
