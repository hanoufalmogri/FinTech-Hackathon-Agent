import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { fail } from './errors.ts';

export const RUN_NAME = /^run-[a-f0-9-]+$/u;
const ALIAS = /^TEAM-\d+$/u;

export const ReviewEntry = z.object({
  alias: z.string().regex(ALIAS),
  /** "reason: detail" strings; details name fields, never applicant content. */
  reasons: z.array(z.string()),
});

/** Stored per run. `mapping` links aliases to original team codes and stays local. */
export const RunMetadata = z
  .object({
    run: z.string().regex(RUN_NAME),
    createdAt: z.string().optional(),
    expiresAt: z.string(),
    mapping: z.record(z.string().regex(ALIAS), z.string()),
    previewHash: z.string().optional(),
    needsHumanReview: z.array(ReviewEntry).optional(),
    rubric: z.unknown().optional(),
    catalogVersion: z.string().optional(),
    catalogSourceHash: z.string().optional(),
  })
  .loose();

export type RunMetadataType = z.infer<typeof RunMetadata>;

export async function privateDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (info.isSymbolicLink() || (info.mode & 0o077) !== 0) {
    fail('data_dir_invalid', 'Data directory must be private (permissions 700), not a symlink');
  }
}

/** Creates a new file; never overwrites. */
export async function save(path: string, data: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
}

/** Writes via a temporary file and rename, so an interrupted run never leaves half a file. */
export async function saveAtomic(path: string, content: string): Promise<void> {
  const temporary = `${path}.partial`;
  await writeFile(temporary, content, { mode: 0o600 });
  await rename(temporary, path);
}

export async function load(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, 'utf8')) as unknown;
}

export async function loadMetadata(runFolder: string): Promise<RunMetadataType> {
  const parsed = RunMetadata.safeParse(await load(join(runFolder, 'metadata.json')));
  if (!parsed.success) fail('run_invalid', 'Run metadata is missing or invalid');
  return parsed.data;
}

export async function writeMetadata(runFolder: string, meta: RunMetadataType): Promise<void> {
  await saveAtomic(join(runFolder, 'metadata.json'), `${JSON.stringify(meta, null, 2)}\n`);
}

export function isExpired(meta: RunMetadataType, now = Date.now()): boolean {
  return Date.parse(meta.expiresAt) <= now;
}

export function safeDataDir(value: string): string {
  const path = resolve(value);
  const project = resolve('.');
  const fromData = relative(path, project);
  const isAncestorOrSame = fromData === '' || fromData.split(sep)[0] !== '..';
  if (isAncestorOrSame) {
    fail('data_dir_invalid', 'DATA_DIR cannot be the project directory or its ancestor');
  }
  if (path.includes(`${sep}barq-hackahon`)) {
    fail('data_dir_invalid', 'DATA_DIR cannot be inside the website repository');
  }
  return path;
}

export async function runFolders(data: string): Promise<string[]> {
  await privateDir(data);
  const entries = await readdir(data, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && RUN_NAME.test(e.name))
    .map((e) => join(data, e.name));
}

/** Deletes a team's stored previews, reports and worksheets from every run. */
export async function removeTeam(data: string, code: string): Promise<number> {
  let count = 0;
  for (const run of await runFolders(data)) {
    const meta = await loadMetadata(run);
    for (const [alias, original] of Object.entries(meta.mapping)) {
      if (original !== code) continue;
      await rm(join(run, alias), { recursive: true, force: true });
      meta.mapping = Object.fromEntries(
        Object.entries(meta.mapping).filter(([key]) => key !== alias),
      );
      meta.needsHumanReview = meta.needsHumanReview?.filter((entry) => entry.alias !== alias);
      count++;
    }
    await writeMetadata(run, meta);
  }
  return count;
}

/** Deletes runs past their retention date. */
export async function prune(data: string): Promise<number> {
  let count = 0;
  for (const run of await runFolders(data)) {
    if (!isExpired(await loadMetadata(run))) continue;
    await rm(run, { recursive: true });
    count++;
  }
  return count;
}

/** One CSV cell, quoted, with spreadsheet formulas neutralised. */
export function csvCell(value: unknown): string {
  let text = '';
  if (typeof value === 'string') text = value;
  else if (typeof value === 'number' || typeof value === 'boolean') text = String(value);
  else if (value !== null && value !== undefined) text = JSON.stringify(value);
  if (/^\s*[=+\-@]/u.test(text) || /^[\t\r]/u.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function csvTable(rows: readonly (readonly unknown[])[]): string {
  return `${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
