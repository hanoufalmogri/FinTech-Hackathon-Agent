import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { EvaluatorError, fail, reasonOf } from './errors.ts';
import { readBounded } from './http.ts';
import type { IdentityEntry } from './identity.ts';
import type { Member, Team } from './types.ts';

const MAX_CV_BYTES = 5_000_000;
const MAX_TEXT = 18_000;
const MIN_TEXT = 30;
const GITHUB_REPO = /^https:\/\/github\.com\/([a-z\d-]{1,39})\/([a-z\d_.-]{1,100})\/?$/iu;

const Manifest = z.array(
  z
    .object({
      team_code: z.string(),
      member_email: z.string(),
      cv: z.string().optional(),
      github: z.string().optional(),
      redact: z.array(z.string().min(2)).default([]),
    })
    .strict(),
);
type ManifestEntry = z.infer<typeof Manifest>[number];

export interface SourceOptions {
  /** CVs are read only with --include-cvs, and never for a remote endpoint. */
  includeCvs: boolean;
  fetchGithub: boolean;
  githubFetch?: typeof fetch;
}

function nextId(team: Team): string {
  return `SOURCE-${String(team.sources.length + 1)}`;
}

async function extractPdf(path: string): Promise<string> {
  if ((await stat(path)).size > MAX_CV_BYTES) fail('cv_unreadable', 'CV is larger than 5 MB');
  const bytes = await readFile(path);
  if (bytes.subarray(0, 5).toString() !== '%PDF-') fail('cv_unreadable', 'CV is not a PDF');
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: bytes });
  try {
    const { text } = await parser.getText();
    if (text.trim().length < MIN_TEXT || text.length > MAX_TEXT) {
      fail('cv_unreadable', 'CV text is empty, scanned or too long');
    }
    return text;
  } finally {
    await parser.destroy();
  }
}

async function addCv(team: Team, member: Member, path: string): Promise<void> {
  try {
    const text = await extractPdf(path);
    team.sources.push({ id: nextId(team), member: member.alias, field: 'cv', kind: 'cv', text });
  } catch (error) {
    team.warnings.push(
      `${member.alias}: CV could not be extracted within limits (${reasonOf(error)}); ` +
        'no penalty. Paste relevant evidence into the application instead.',
    );
  }
}

async function addGithub(
  team: Team,
  member: Member,
  url: string,
  options: SourceOptions,
): Promise<IdentityEntry[]> {
  const match = GITHUB_REPO.exec(url);
  if (!match) fail('github_url_invalid', 'GitHub manifest needs an explicit public repo URL');
  const [, owner, repo] = match;
  const identities: IdentityEntry[] = [
    { kind: 'custom', value: owner },
    { kind: 'custom', value: repo },
    { kind: 'url', value: url },
  ];
  const transport = options.githubFetch ?? fetch;
  try {
    const response = await transport(`https://api.github.com/repos/${owner}/${repo}/readme`, {
      headers: { Accept: 'application/vnd.github.raw+json' },
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    if (!response.ok) fail('github_unavailable', `GitHub HTTP ${String(response.status)}`);
    const text = await readBounded(response, MAX_TEXT, 'github_unavailable');
    const field = 'repository_readme_self_reported';
    team.sources.push({ id: nextId(team), member: member.alias, field, kind: 'github', text });
    team.warnings.push(`${member.alias}: GitHub README only; code and authorship not verified.`);
  } catch (error) {
    const reason = error instanceof EvaluatorError ? error.code : reasonOf(error);
    team.warnings.push(`${member.alias}: GitHub evidence unavailable (${reason}); no penalty.`);
  }
  return identities;
}

function findMember(teams: Team[], entry: ManifestEntry): { team: Team; member: Member } {
  const team = teams.find((t) => t.code === entry.team_code);
  const member = team?.members.find((m) => m.email === entry.member_email.toLowerCase());
  if (!team || !member) fail('manifest_mismatch', 'Manifest member does not match the import');
  return { team, member };
}

/**
 * Adds optional CV and GitHub evidence from a local manifest. Returns extra identity values
 * (manifest `redact` terms, repository owner/name) to add to the run's masking dictionary.
 */
export async function addSources(
  teams: Team[],
  file: string,
  options: SourceOptions,
): Promise<IdentityEntry[]> {
  const entries = Manifest.parse(JSON.parse(await readFile(file, 'utf8')));
  const seen = new Set<string>();
  const identities: IdentityEntry[] = [];
  for (const entry of entries) {
    const { team, member } = findMember(teams, entry);
    const key = `${team.code}|${member.alias}`;
    if (seen.has(key)) fail('manifest_mismatch', 'Duplicate manifest member');
    seen.add(key);
    identities.push(...entry.redact.map((value): IdentityEntry => ({ kind: 'custom', value })));
    if (entry.cv && options.includeCvs) {
      await addCv(team, member, resolve(dirname(file), entry.cv));
    } else if (entry.cv) {
      team.warnings.push(`${member.alias}: CV not read (--include-cvs not set); no penalty.`);
    }
    if (entry.github && options.fetchGithub) {
      identities.push(...(await addGithub(team, member, entry.github, options)));
    }
  }
  return identities;
}
