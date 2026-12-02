import { parse } from 'csv-parse/sync';
import { fail } from './errors.ts';
import type { IdentityEntry } from './identity.ts';
import {
  EXPORT_HEADER,
  MEMBER_EVIDENCE_FIELDS,
  REPEATED_TEAM_FIELDS,
  REQUIRED_MEMBER_ANSWERS,
  REQUIRED_TEAM_ANSWERS,
  TEAM_EVIDENCE_FIELDS,
  type ExportColumn,
  type ExportRow,
} from './schema.ts';
import type { AnswerLanguage, ImportResult, Member, ReviewFlag, Source, Team } from './types.ts';

const MAX_BYTES = 30_000_000;
const MAX_ROWS = 10_000;
const MAX_FIELD = 18_000;
const MAX_TEAM_SIZE = 20;
const PROFILE_URL_SEPARATOR = ' | ';

const TRUE_VALUES = new Set(['yes', 'true', '1', 'complete', 'نعم']);
const FALSE_VALUES = new Set(['no', 'false', '0', 'incomplete', 'لا']);
const INJECTION_HINT = /ignore.{0,40}(instruction|previous)|system prompt|اعط.{0,10}درجة/iu;

// ---------------------------------------------------------------------------------------
// Header and row validation
// ---------------------------------------------------------------------------------------

function checkHeader(header: string[]): void {
  if (new Set(header).size !== header.length) {
    fail('duplicate_header', 'The CSV has duplicate column names.');
  }
  if (!header.includes('mobile')) {
    fail(
      'barq_sharing_export',
      'This looks like the "Export for Barq" file (no mobile column). It can leave out members ' +
        'and cannot be masked reliably. Use the internal dashboard export instead.',
    );
  }
  const expected: readonly string[] = EXPORT_HEADER;
  const sameOrder =
    header.length === expected.length && header.every((name, i) => name === expected[i]);
  if (sameOrder) return;
  const missing = expected.filter((name) => !header.includes(name));
  const extra = header.filter((name) => !expected.includes(name));
  fail(
    'unexpected_header',
    'Expected the internal dashboard export header in its exact order. ' +
      `Missing: ${missing.join(', ') || 'none'}. Unexpected: ${extra.join(', ') || 'none'}.` +
      (missing.length || extra.length ? '' : ' Columns are present but in a different order.'),
  );
}

/** Removes the spreadsheet formula guard the website adds ('=…, '+…, '-…, '@…). */
function unescapeCell(value: string): string {
  return value.replace(/^'(?=[=+\-@\t\r])/u, '').trim();
}

function parseRows(text: string): ExportRow[] {
  if (Buffer.byteLength(text) > MAX_BYTES) fail('csv_too_large', 'CSV limit is 30 MB.');
  let header: string[] = [];
  const records: Record<string, string>[] = parse(text, {
    bom: true,
    skip_empty_lines: true,
    max_record_size: 100_000,
    columns: (names: string[]) => {
      header = names;
      checkHeader(names);
      return names;
    },
  });
  if (!header.length) fail('unexpected_header', 'The CSV has no header row.');
  if (!records.length || records.length > MAX_ROWS) {
    fail('row_count_out_of_range', `Import must contain 1–${String(MAX_ROWS)} member rows.`);
  }
  return records.map((record) => {
    const row = {} as ExportRow;
    for (const column of EXPORT_HEADER) {
      const value = unescapeCell(record[column] ?? '');
      if (value.length > MAX_FIELD) fail('field_too_long', 'A field exceeds 18,000 characters.');
      row[column] = value;
    }
    return row;
  });
}

function groupByTeam(rows: ExportRow[]): Map<string, ExportRow[]> {
  const groups = new Map<string, ExportRow[]>();
  for (const row of rows) {
    if (!row.team_code) fail('missing_team_code', 'A row has no team_code.');
    const group = groups.get(row.team_code) ?? [];
    group.push(row);
    groups.set(row.team_code, group);
  }
  return groups;
}

function checkMemberIdentity(rows: ExportRow[], seenEmails: Set<string>): void {
  for (const row of rows) {
    const email = row.email.toLowerCase();
    if (!email || seenEmails.has(email)) {
      fail('duplicate_member_email', 'A member email is missing or appears twice.');
    }
    seenEmails.add(email);
    if (!row.name_ar && !row.name_en) {
      fail('missing_member_name', 'Every member needs a name locally so it can be masked.');
    }
  }
}

// ---------------------------------------------------------------------------------------
// Review flags: reasons a person, not the model, must look at the team
// ---------------------------------------------------------------------------------------

function conflictingFields(rows: ExportRow[]): ExportColumn[] {
  const first = rows[0];
  return REPEATED_TEAM_FIELDS.filter((field) => rows.some((row) => row[field] !== first[field]));
}

function countFlags(first: ExportRow, rowCount: number): ReviewFlag[] {
  const size = Number(first.team_size);
  const registered = Number(first.members_registered);
  const validCounts =
    Number.isInteger(size) &&
    Number.isInteger(registered) &&
    size >= 1 &&
    size <= MAX_TEAM_SIZE &&
    registered >= 1 &&
    registered <= size;
  if (!validCounts) {
    return [{ reason: 'invalid_member_counts', detail: 'team_size / members_registered' }];
  }
  const flags: ReviewFlag[] = [];
  if (registered !== rowCount) {
    flags.push({
      reason: 'member_rows_mismatch',
      detail: `${String(rowCount)} member rows, members_registered ${String(registered)}`,
    });
  }
  if (registered < size) {
    flags.push({
      reason: 'incomplete_team',
      detail: `${String(registered)} of ${String(size)} members registered`,
    });
  }
  return flags;
}

function completionFlags(first: ExportRow): ReviewFlag[] {
  const value = first.team_complete.toLowerCase();
  if (TRUE_VALUES.has(value)) return [];
  if (FALSE_VALUES.has(value)) {
    return [{ reason: 'incomplete_team', detail: 'team_complete is no' }];
  }
  return [{ reason: 'unrecognised_team_complete', detail: 'team_complete' }];
}

function missingAnswerFlags(rows: ExportRow[], members: Member[]): ReviewFlag[] {
  const first = rows[0];
  const missing: string[] = REQUIRED_TEAM_ANSWERS.filter((field) => !first[field]);
  rows.forEach((row, i) => {
    for (const field of REQUIRED_MEMBER_ANSWERS) {
      if (!row[field]) missing.push(`${members[i].alias}.${field}`);
    }
  });
  return missing.length ? [{ reason: 'missing_required_answer', detail: missing.join(', ') }] : [];
}

function reviewFlags(rows: ExportRow[], members: Member[]): ReviewFlag[] {
  const conflicts = conflictingFields(rows);
  if (conflicts.length) {
    return [{ reason: 'conflicting_team_fields', detail: conflicts.join(', ') }];
  }
  const flags = [...countFlags(rows[0], rows.length), ...completionFlags(rows[0])];
  const unique = flags.filter(
    (flag, i) => flags.findIndex((other) => other.reason === flag.reason) === i,
  );
  return [...unique, ...missingAnswerFlags(rows, members)];
}

// ---------------------------------------------------------------------------------------
// Identity dictionary and evidence
// ---------------------------------------------------------------------------------------

function identitiesOf(code: string, rows: ExportRow[]): IdentityEntry[] {
  const entries: IdentityEntry[] = [{ kind: 'code', value: code }];
  for (const name of new Set(rows.map((row) => row.team_name))) {
    entries.push({ kind: 'team_name', value: name });
  }
  for (const row of rows) {
    entries.push(
      { kind: 'person_name', value: row.name_ar },
      { kind: 'person_name', value: row.name_en },
      { kind: 'email', value: row.email },
      { kind: 'phone', value: row.mobile },
      { kind: 'place', value: row.city },
      { kind: 'organisation', value: row.university },
      { kind: 'organisation', value: row.employer },
    );
    for (const link of row.profile_urls.split(PROFILE_URL_SEPARATOR.trim())) {
      entries.push({ kind: 'url', value: link.trim() });
    }
  }
  return entries.filter((entry) => entry.value.trim().length > 0);
}

function evidenceOf(rows: ExportRow[], members: Member[]): Source[] {
  const sources: Source[] = [];
  const add = (field: string, text: string, member: string | null): void => {
    if (!text) return; // Empty optional answers add nothing: no source, no penalty.
    sources.push({
      id: `SOURCE-${String(sources.length + 1)}`,
      member,
      field,
      text,
      kind: 'application',
    });
  };
  for (const field of TEAM_EVIDENCE_FIELDS) add(field, rows[0][field], null);
  rows.forEach((row, i) => {
    for (const field of MEMBER_EVIDENCE_FIELDS) add(field, row[field], members[i].alias);
  });
  return sources;
}

/** Language of the free-text answers, used only for the spread report. */
export function answerLanguage(sources: Source[]): AnswerLanguage {
  const text = sources
    .filter((s) => !['track', 'challenge_1', 'challenge_2'].includes(s.field))
    .map((s) => s.text)
    .join(' ');
  const arabic = text.match(/\p{Script=Arabic}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (arabic + latin === 0) return 'unknown';
  const share = arabic / (arabic + latin);
  if (share >= 0.7) return 'ar';
  if (share <= 0.3) return 'en';
  return 'mixed';
}

function buildTeam(code: string, rows: ExportRow[], index: number): Team {
  const members: Member[] = rows.map((row, j) => ({
    alias: `MEMBER-${String(j + 1).padStart(2, '0')}`,
    email: row.email.toLowerCase(),
    leader: TRUE_VALUES.has(row.is_leader.toLowerCase()),
  }));
  const review = reviewFlags(rows, members);
  const conflicted = review.some((flag) => flag.reason === 'conflicting_team_fields');
  const sources = conflicted ? [] : evidenceOf(rows, members);
  const warnings: string[] = [];
  if (sources.some((source) => INJECTION_HINT.test(source.text))) {
    warnings.push('Possible instructions in source material; human review required, no penalty.');
  }
  return {
    code,
    alias: `TEAM-${String(index + 1).padStart(3, '0')}`,
    members,
    identities: identitiesOf(code, rows),
    sources,
    warnings,
    review,
    language: answerLanguage(sources),
  };
}

/**
 * Reads the internal dashboard export (one row per member, team fields repeated).
 * Structural problems fail the whole import. Team-level problems (conflicts, incomplete
 * teams, missing required answers) put that team on the human-review list instead.
 */
export function importCsv(text: string): ImportResult {
  const rows = parseRows(text);
  const groups = groupByTeam(rows);
  const seenEmails = new Set<string>();
  const teams = [...groups.entries()].map(([code, members], index) => {
    checkMemberIdentity(members, seenEmails);
    return buildTeam(code, members, index);
  });
  return { teams, identities: teams.flatMap((team) => team.identities) };
}

export function needsReview(team: Team): boolean {
  return team.review.length > 0;
}
