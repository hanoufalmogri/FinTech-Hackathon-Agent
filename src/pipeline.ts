/**
 * Evaluation orchestration: import → mask → preview → (approved) one model call per team →
 * validate → save. Batches are resumable: re-running with --resume skips teams that already
 * have a saved report and retries the rest, provided the preview hash is unchanged.
 */
import { randomUUID } from 'node:crypto';
import { readFile, rm, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import {
  Catalog,
  challengeContext,
  normaliseRelevance,
  validateGrounding,
  type ChallengeContext,
} from './challenges.ts';
import { EvaluatorError, fail, reasonOf, type ReasonCode } from './core/errors.ts';
import {
  combineMatchers,
  compileIdentities,
  type IdentityEntry,
  type IdentityMatcher,
  type MatcherSet,
} from './core/identity.ts';
import { importCsv, needsReview, teamScopedIdentities } from './core/import.ts';
import {
  DEFAULT_REQUEST_SETTINGS,
  invoke,
  resolveEndpoint,
  resolveRequestSettings,
  resolveValidationRetries,
  type ChatRequest,
  type Endpoint,
  type RequestSettings,
} from './core/model.ts';
import { assertPrivate, hash, MASK_VERSION, sanitizeSources } from './core/privacy.ts';
import {
  isExpired,
  load,
  loadMetadata,
  privateDir,
  save,
  saveAtomic,
  writeMetadata,
  type RunMetadataType,
} from './core/reports.ts';
import { addSources } from './core/sources.ts';
import type { Source, Team } from './core/types.ts';
import { Rubric, validateReport, type RubricType } from './domain.ts';
import { fingerprint, PROMPT_VERSION, requestBody } from './prompt.ts';
import { renderReportText, type StoredReportType } from './report.ts';
import { criterionScores, score } from './scoring.ts';

const MAX_PAYLOAD_CHARS = 120_000;
const DAY_MS = 86_400_000;

export type RunMode = 'demo' | 'preview' | 'live';

export interface EvaluateOptions {
  input: string;
  rubricPath: string;
  catalogPath: string;
  dataDir: string;
  retentionDays: number;
  mode: RunMode;
  evidenceOnly: boolean;
  approvePreview?: string;
  manifest?: string;
  fetchGithub: boolean;
  includeCvs: boolean;
  /** Existing run folder to continue. */
  resume?: string;
  env: {
    LLM_BASE_URL?: string;
    ALLOW_REMOTE_PROVIDER?: string;
    LLM_MODEL?: string;
    LLM_API_KEY?: string;
    LLM_TIMEOUT_MS?: string;
    LLM_TEMPERATURE?: string;
    LLM_JSON_MODE?: string;
    LLM_MAX_TOKENS?: string;
    LLM_VALIDATION_RETRIES?: string;
  };
  transport?: typeof fetch;
  log: (line: string) => void;
}

export interface PreparedTeam {
  team: Team;
  sources: Source[];
  context: ChallengeContext;
  body: ChatRequest;
  baseline: ChatRequest;
  hash: string;
  /** Run-wide identities plus this team's own team name. */
  matcher: MatcherSet;
}

export interface EvaluateSummary {
  runDir: string;
  previewHash: string;
  teams: number;
  evaluated: number;
  resumedSkipped: number;
  failed: number;
  needsHumanReview: { alias: string; reasons: string[] }[];
  evidenceOnly: boolean;
}

interface RunContext {
  options: EvaluateOptions;
  rubric: RubricType;
  catalogVersion: string;
  evidenceOnly: boolean;
  endpoint: Endpoint | null;
  model: string;
  validationRetries: number;
  directory: string;
  run: string;
}

// ---------------------------------------------------------------------------------------
// Preparation (no network)
// ---------------------------------------------------------------------------------------

/** Reads config files and validates every .env setting before any applicant data is read. */
async function loadConfig(options: EvaluateOptions): Promise<{
  rubric: RubricType;
  catalog: ReturnType<typeof Catalog.parse>;
  settings: RequestSettings;
  validationRetries: number;
}> {
  const rubric = Rubric.parse(await load(options.rubricPath));
  const catalog = Catalog.parse(await load(options.catalogPath));
  const settings = resolveRequestSettings(options.env);
  const validationRetries = resolveValidationRetries(options.env);
  return { rubric, catalog, settings, validationRetries };
}

/** Report failures worth another model call in the same run. Provider errors are not. */
const RETRYABLE: readonly ReasonCode[] = [
  'report_invalid',
  'grounding_invalid',
  'provider_response_invalid',
];

function isRetryable(error: unknown): boolean {
  return error instanceof EvaluatorError && RETRYABLE.includes(error.code);
}

function endpointFor(options: EvaluateOptions): Endpoint | null {
  if (options.mode === 'demo') return null;
  const endpoint = resolveEndpoint(options.env);
  if (options.includeCvs && endpoint.remote) {
    fail('cv_remote_refused', 'CVs are never sent to a remote endpoint; drop --include-cvs');
  }
  if (endpoint.warning) options.log(endpoint.warning);
  return endpoint;
}

export function prepareTeam(
  team: Team,
  rubric: RubricType,
  evidenceOnly: boolean,
  model: string,
  catalog: ReturnType<typeof Catalog.parse>,
  globalMatcher: IdentityMatcher,
  settings: RequestSettings = DEFAULT_REQUEST_SETTINGS,
): PreparedTeam {
  const matcher = combineMatchers(globalMatcher, compileIdentities(teamScopedIdentities(team)));
  const context = challengeContext(team.sources, catalog);
  team.warnings.push(...context.warnings);
  const sources = sanitizeSources(team.sources, matcher);
  const body = requestBody(sources, rubric, evidenceOnly, model, context, settings);
  const baseline = requestBody([], rubric, evidenceOnly, model, context, settings);
  const serialized = JSON.stringify(body);
  if (serialized.length > MAX_PAYLOAD_CHARS) {
    fail('payload_too_large', 'Team evidence exceeds the model payload budget; shorten locally');
  }
  assertPrivate(serialized, matcher, JSON.stringify(baseline));
  return { team, sources, context, body, baseline, hash: fingerprint(body, rubric), matcher };
}

function reviewList(teams: Team[]): EvaluateSummary['needsHumanReview'] {
  return teams
    .filter(needsReview)
    .map((t) => ({ alias: t.alias, reasons: t.review.map((r) => `${r.reason}: ${r.detail}`) }));
}

export function previewHashOf(
  endpoint: Endpoint | null,
  model: string,
  prepared: PreparedTeam[],
  review: EvaluateSummary['needsHumanReview'],
): string {
  return hash({
    provider: endpoint?.baseUrl ?? null,
    model,
    teams: prepared.map((p) => p.hash),
    review,
  });
}

// ---------------------------------------------------------------------------------------
// Run folder
// ---------------------------------------------------------------------------------------

async function openRun(
  options: EvaluateOptions,
  meta: Omit<RunMetadataType, 'run' | 'createdAt' | 'expiresAt'>,
): Promise<{ directory: string; run: string }> {
  if (options.resume) {
    const directory = resolve(options.resume);
    const existing = await loadMetadata(directory);
    if (existing.run !== basename(directory)) fail('run_invalid', 'Run identifier mismatch');
    if (isExpired(existing)) fail('run_invalid', 'Run has expired; start a new run');
    if (existing.previewHash !== meta.previewHash) {
      fail('run_invalid', 'Inputs or configuration changed since this run; start a new run');
    }
    return { directory, run: existing.run };
  }
  const run = `run-${randomUUID()}`;
  const directory = join(options.dataDir, run);
  await privateDir(directory);
  const now = Date.now();
  await save(join(directory, 'metadata.json'), {
    ...meta,
    run,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + options.retentionDays * DAY_MS).toISOString(),
  });
  return { directory, run };
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// ---------------------------------------------------------------------------------------
// Per-team evaluation
// ---------------------------------------------------------------------------------------

/** Demo output: quotes the first sources verbatim; makes no assessment and no call. */
function demoReport(sources: Source[]): unknown {
  return {
    summary: 'DEMO: no model assessment. This verifies the pipeline only.',
    evidence: sources
      .filter((s) => s.text.length >= 5)
      .slice(0, 3)
      .map((s, i) => ({
        id: `E${String(i + 1)}`,
        source: s.id,
        quote: s.text.slice(0, 250),
        interpretation: 'Self-reported source excerpt; not independently verified.',
      })),
    ratings: [],
    unknowns: ['Capability has not been assessed in demo mode.'],
    questions: ['What did each member personally build or test?'],
  };
}

async function assess(
  ctx: RunContext,
  p: PreparedTeam,
): Promise<{ raw: unknown; tokens: number | null }> {
  if (ctx.options.mode === 'demo' || !ctx.endpoint)
    return { raw: demoReport(p.sources), tokens: null };
  const { env } = ctx.options;
  const result = await invoke(p.body, p.matcher, {
    baseUrl: ctx.endpoint.baseUrl,
    allowRemote: env.ALLOW_REMOTE_PROVIDER === 'yes',
    apiKey: env.LLM_API_KEY ?? '',
    timeoutMs: Number(env.LLM_TIMEOUT_MS ?? '60000'),
    baseline: p.baseline,
    transport: ctx.options.transport,
  });
  return { raw: result.raw, tokens: result.usage };
}

async function evaluateTeam(ctx: RunContext, p: PreparedTeam): Promise<StoredReportType> {
  const started = performance.now();
  const demo = ctx.options.mode === 'demo';
  const { raw, tokens } = await assess(ctx, p);
  const validated = validateReport(raw, p.sources, ctx.rubric, ctx.evidenceOnly || demo);
  const { report: assessment, warning } = demo
    ? { report: validated, warning: null }
    : normaliseRelevance(validated);
  if (!demo) validateGrounding(assessment, p.sources, ctx.rubric, p.context);
  const warnings = warning ? [...p.team.warnings, warning] : p.team.warnings;
  assertPrivate(JSON.stringify(assessment), p.matcher, JSON.stringify(p.baseline));
  const mode = demo ? 'demo' : ctx.evidenceOnly ? 'evidence-only' : 'scored';
  return {
    run: ctx.run,
    team: p.team.alias,
    mode,
    score: mode === 'scored' ? score(assessment, ctx.rubric) : null,
    criterionScores: mode === 'scored' ? criterionScores(assessment, ctx.rubric) : null,
    assessment,
    assessableCriteria: assessment.ratings.filter((r) => r.rating !== null).length,
    criterionCount: ctx.rubric.criteria.length,
    sourceCount: p.sources.length,
    track: p.context.selectedTrack,
    primaryChallenge: p.context.primary,
    language: p.team.language,
    warnings,
    humanReviewRequired: true,
    model: ctx.model,
    provider: demo || !ctx.endpoint ? null : new URL(ctx.endpoint.baseUrl).origin,
    inputHash: p.hash,
    rubricVersion: ctx.rubric.version,
    catalogVersion: ctx.catalogVersion,
    promptVersion: PROMPT_VERSION,
    maskVersion: MASK_VERSION,
    generatedAt: new Date().toISOString(),
    tokens,
    durationMs: Math.round(performance.now() - started),
  };
}

type TeamOutcome = 'evaluated' | 'skipped' | 'failed' | 'previewed';

/**
 * One model call per attempt. A report that fails validation is retried up to
 * LLM_VALIDATION_RETRIES times; any other failure (provider error, privacy block) is not.
 */
async function evaluateWithRetries(
  ctx: RunContext,
  p: PreparedTeam,
  countAttempt: () => number,
): Promise<StoredReportType> {
  for (;;) {
    const attempt = countAttempt();
    try {
      return await evaluateTeam(ctx, p);
    } catch (error) {
      if (!isRetryable(error) || attempt > ctx.validationRetries) throw error;
    }
  }
}

async function processTeam(ctx: RunContext, p: PreparedTeam): Promise<TeamOutcome> {
  const folder = join(ctx.directory, p.team.alias);
  await privateDir(folder);
  const previewPath = join(folder, 'preview.json');
  if (!(await exists(previewPath))) {
    await save(previewPath, {
      request: p.body,
      inputHash: p.hash,
      warnings: p.team.warnings,
      notice:
        'Inspect for unknown names, addresses and indirect identifiers. Add manifest redact ' +
        'values or remove sensitive source text, then preview again.',
    });
  }
  if (ctx.options.mode === 'preview') return 'previewed';
  const reportPath = join(folder, 'report.json');
  if (await exists(reportPath)) return 'skipped';
  await rm(join(folder, 'error.json'), { force: true });
  const started = performance.now();
  let attempts = 0;
  try {
    const report = await evaluateWithRetries(ctx, p, () => ++attempts);
    report.attempts = attempts;
    report.durationMs = Math.round(performance.now() - started);
    await saveAtomic(join(folder, 'report.txt'), renderReportText(report));
    await saveAtomic(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    return 'evaluated';
  } catch (error) {
    await save(join(folder, 'error.json'), {
      reason: reasonOf(error),
      attempts,
      error:
        'Evaluation failed validation or the provider request. No report saved. ' +
        'Fix configuration and re-run with --resume to retry only the failed teams.',
    });
    return 'failed';
  }
}

// ---------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------

export async function evaluate(options: EvaluateOptions): Promise<EvaluateSummary> {
  const { rubric, catalog, settings, validationRetries } = await loadConfig(options);
  const evidenceOnly = options.evidenceOnly || !rubric.approved;
  const endpoint = endpointFor(options);
  const model =
    options.mode === 'demo' ? 'demo-no-model' : (options.env.LLM_MODEL ?? 'UNCONFIGURED');

  const imported = importCsv(await readFile(options.input, 'utf8'));
  for (const warning of imported.warnings) options.log(warning);
  const extra: IdentityEntry[] = options.manifest
    ? await addSources(imported.teams, options.manifest, options)
    : [];
  // Global identities; each team adds only its own team name in prepareTeam().
  const matcher = compileIdentities([...imported.identities, ...extra]);

  const ready = imported.teams.filter((t) => !needsReview(t));
  // Request settings are part of the body, so the preview hash covers them.
  const prepared = ready.map((t) =>
    prepareTeam(t, rubric, evidenceOnly, model, catalog, matcher, settings),
  );
  const review = reviewList(imported.teams);
  const previewHash = previewHashOf(endpoint, model, prepared, review);

  if (options.mode === 'live' && options.approvePreview !== previewHash) {
    throw new EvaluatorError(
      'preview_not_approved',
      'Live run blocked. Generate --preview-redacted, inspect ALL team previews, then use ' +
        '--allow-model --approve-preview with its hash.',
    );
  }

  const { directory, run } = await openRun(options, {
    mapping: Object.fromEntries(imported.teams.map((t) => [t.alias, t.code])),
    needsHumanReview: review,
    rubric,
    catalogVersion: catalog.version,
    catalogSourceHash: catalog.source.sha256,
    previewHash,
  });
  const ctx: RunContext = {
    options,
    rubric,
    catalogVersion: catalog.version,
    evidenceOnly,
    endpoint,
    model,
    validationRetries,
    directory,
    run,
  };

  const outcomes: TeamOutcome[] = [];
  for (const p of prepared) outcomes.push(await processTeam(ctx, p));
  const meta = await loadMetadata(directory);
  await writeMetadata(directory, { ...meta, lastRunAt: new Date().toISOString() });

  return {
    runDir: directory,
    previewHash,
    teams: imported.teams.length,
    evaluated: outcomes.filter((o) => o === 'evaluated').length,
    resumedSkipped: outcomes.filter((o) => o === 'skipped').length,
    failed: outcomes.filter((o) => o === 'failed').length,
    needsHumanReview: review,
    evidenceOnly,
  };
}
