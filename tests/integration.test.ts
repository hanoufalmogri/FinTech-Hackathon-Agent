import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importCsv, maskingIdentities } from '../src/core/import.ts';
import { sanitizeSources } from '../src/core/privacy.ts';
import { addSources } from '../src/core/sources.ts';
import { fixtureCsv, root } from './helpers.ts';

/** A minimal text PDF built in memory (synthetic content). */
function pdf(): string {
  const content =
    'BT /F1 12 Tf 50 700 Td (Name: Hidden Person) Tj 0 -20 Td ' +
    '(Built a TypeScript registration tool and tested duplicates.) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ' +
      '/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${String(content.length)} >>\nstream\n${content}\nendstream`,
  ];
  let text = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(text));
    text += `${String(i + 1)} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(text);
  const entries = offsets.map((x) => `${String(x).padStart(10, '0')} 00000 n \n`).join('');
  return (
    `${text}xref\n0 6\n0000000000 65535 f \n${entries}trailer\n<< /Size 6 /Root 1 0 R >>\n` +
    `startxref\n${String(xref)}\n%%EOF`
  );
}

test('PDF extraction is local and its identity line is masked', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-cv-'));
  try {
    await writeFile(join(dir, 'cv.pdf'), pdf());
    const manifest = [
      {
        team_code: 'FH-T001',
        member_email: 'noura.alotaibi@example.test',
        cv: 'cv.pdf',
        redact: ['Hidden Person'],
      },
    ];
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
    const imported = importCsv(fixtureCsv);
    const { teams } = imported;
    const extra = await addSources(teams, join(dir, 'manifest.json'), {
      includeCvs: true,
      fetchGithub: false,
    });
    const team = teams[0];
    assert.ok(team);
    const cv = sanitizeSources(team.sources, [...maskingIdentities(team, imported), ...extra]).find(
      (s) => s.kind === 'cv',
    );
    assert.ok(cv);
    assert.ok(cv.text.includes('TypeScript'));
    assert.ok(!cv.text.includes('Hidden Person'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI demo, preview, export and deletion work without a model', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dal-cli-'));
  const env = {
    ...process.env,
    DATA_DIR: dir,
    RETENTION_DAYS: '1',
    LLM_BASE_URL: '',
    ALLOW_REMOTE_PROVIDER: '',
  };
  const run = (args: string[]): SpawnSyncReturns<string> =>
    spawnSync(process.execPath, ['src/cli.ts', ...args], { cwd: root, env, encoding: 'utf8' });
  try {
    const result = run(['evaluate', '--input', 'fixtures/applications.csv', '--demo']);
    assert.equal(result.status, 0, result.stderr);
    const folders = (await readdir(dir)).filter((x) => x.startsWith('run-'));
    const report = JSON.parse(
      await readFile(join(dir, folders[0] ?? '', 'TEAM-001/report.json'), 'utf8'),
    ) as { score: unknown; mode: string };
    assert.equal(report.score, null);
    assert.equal(report.mode, 'demo');
    const preview = run(['evaluate', '--input', 'fixtures/applications.csv', '--preview-redacted']);
    assert.equal(preview.status, 0, preview.stderr);
    const blocked = run(['evaluate', '--input', 'fixtures/applications.csv']);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /preview_not_approved/);
    const output = run(['export']);
    assert.equal(output.status, 0);
    assert.ok(output.stdout.includes('TEAM-001'));
    assert.ok(!output.stdout.includes('FH-T001'));
    const deleted = run(['delete-team', '--team', 'FH-T001']);
    assert.equal(deleted.status, 0);
    assert.ok(!run(['export']).stdout.includes('TEAM-001'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
