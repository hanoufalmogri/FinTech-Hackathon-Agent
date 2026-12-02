/**
 * Measures per-team processing time with the MOCKED transport (no model, no network).
 * This is the tool's own overhead: import, masking, gate, validation and file writes.
 * Model time must be measured separately on the real local model (docs/LOCAL_MODEL.md).
 *
 * Usage: node scripts/measure-timing.ts [teams=200]
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluate, type EvaluateOptions } from '../src/pipeline.ts';
import { mockTransport, root, testApprovedRubric, writeRubric } from '../tests/helpers.ts';

const count = Number(process.argv[2] ?? '200');
const fixture = await readFile(join(root, 'fixtures/applications.csv'), 'utf8');
const [header = '', ...rest] = fixture.split('\r\n');
const team2 = rest.filter((line) => line.startsWith('FH-T002,')).join('\r\n');
const rows: string[] = [header];
for (let i = 0; i < count; i++) {
  const id = String(i).padStart(4, '0');
  rows.push(
    team2
      .replaceAll('FH-T002', `FH-S${id}`)
      .replaceAll('@example.test', `${id}@example.test`)
      .replaceAll('Quokka Coders', `Quokka Coders ${id}`),
  );
}

const dir = await mkdtemp(join(tmpdir(), 'dal-timing-'));
try {
  const input = join(dir, 'synthetic.csv');
  await writeFile(input, `${rows.join('\r\n')}\r\n`);
  const rubricPath = await writeRubric(dir, testApprovedRubric);
  const transport = mockTransport();
  const base: EvaluateOptions = {
    input,
    rubricPath,
    catalogPath: join(root, 'config/challenges.json'),
    dataDir: dir,
    retentionDays: 1,
    mode: 'preview',
    evidenceOnly: false,
    fetchGithub: false,
    includeCvs: false,
    env: { LLM_BASE_URL: 'http://127.0.0.1:11434/v1', LLM_MODEL: 'mock' },
    transport: transport.fetch,
    log: () => undefined,
  };
  let started = performance.now();
  const preview = await evaluate(base);
  const previewMs = performance.now() - started;
  started = performance.now();
  const run = await evaluate({ ...base, mode: 'live', approvePreview: preview.previewHash });
  const liveMs = performance.now() - started;
  const perTeam = liveMs / run.evaluated;
  console.log(
    JSON.stringify(
      {
        teams: run.evaluated,
        previewTotalMs: Math.round(previewMs),
        mockedLiveTotalMs: Math.round(liveMs),
        mockedMsPerTeam: Math.round(perTeam * 10) / 10,
        note: 'Excludes model inference. Add (seconds per team on the local model) × teams.',
      },
      null,
      2,
    ),
  );
} finally {
  await rm(dir, { recursive: true, force: true });
}
