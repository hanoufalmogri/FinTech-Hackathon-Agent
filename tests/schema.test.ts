import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { parse } from 'csv-parse/sync';
import { importCsv } from '../src/core/import.ts';
import {
  EXPORT_HEADER,
  fieldUse,
  LOCAL_CHECK_FIELDS,
  MASK_ONLY_FIELDS,
  MEMBER_EVIDENCE_FIELDS,
  NEVER_USED_FIELDS,
  OPTIONAL_ANSWERS,
  REQUIRED_MEMBER_ANSWERS,
  REQUIRED_TEAM_ANSWERS,
  TEAM_EVIDENCE_FIELDS,
} from '../src/core/schema.ts';
import { fixtureCsv, root, shippedRubric } from './helpers.ts';

test('every export column is classified exactly once', () => {
  const lists = [
    TEAM_EVIDENCE_FIELDS,
    MEMBER_EVIDENCE_FIELDS,
    MASK_ONLY_FIELDS,
    LOCAL_CHECK_FIELDS,
    NEVER_USED_FIELDS,
  ].flat();
  assert.equal(lists.length, new Set(lists).size);
  assert.deepEqual([...lists].sort(), [...EXPORT_HEADER].sort());
  for (const column of EXPORT_HEADER) assert.ok(fieldUse(column));
  assert.equal(EXPORT_HEADER.length, 42); // 41 + job_title (questions v4)
  assert.ok(!(EXPORT_HEADER as readonly string[]).includes('profile_complete'));
});

test('questions v4: required answers are team_idea, responsibility and best_project', () => {
  assert.deepEqual([...REQUIRED_TEAM_ANSWERS], ['team_idea']);
  assert.deepEqual([...REQUIRED_MEMBER_ANSWERS], ['responsibility', 'best_project']);
  for (const field of [
    'prototype_plan',
    'challenge_2',
    'team_role',
    'employer',
    'job_title',
    'skills',
  ] as const) {
    assert.ok((OPTIONAL_ANSWERS as readonly string[]).includes(field), field);
  }
});

test('required and optional answers are disjoint evidence fields', () => {
  const evidence: readonly string[] = [...TEAM_EVIDENCE_FIELDS, ...MEMBER_EVIDENCE_FIELDS];
  for (const field of OPTIONAL_ANSWERS) {
    assert.ok(
      !([...REQUIRED_TEAM_ANSWERS, ...REQUIRED_MEMBER_ANSWERS] as string[]).includes(field),
    );
  }
  for (const field of [...REQUIRED_MEMBER_ANSWERS, ...REQUIRED_TEAM_ANSWERS]) {
    assert.ok(evidence.includes(field), field);
  }
});

test('the synthetic fixture uses exactly the export header and covers every case', () => {
  const rows: Record<string, string>[] = parse(fixtureCsv, { columns: true, bom: true });
  assert.equal(fixtureCsv.split('\r\n')[0], EXPORT_HEADER.join(','));
  assert.ok(
    rows.some((r) => r.team_idea.includes('\n') && /\p{Script=Arabic}/u.test(r.team_idea)),
    'multi-line Arabic cell',
  );
  assert.ok(
    rows.some((r) => r.skills.startsWith("'")),
    'spreadsheet formula escaping',
  );
  assert.ok(
    rows.some((r) => r.profile_urls.includes(' | ')),
    'joined profile URLs',
  );
  const { teams } = importCsv(fixtureCsv);
  const flags = (alias: string): string[] =>
    teams.find((t) => t.alias === alias)?.review.map((f) => f.reason) ?? [];
  assert.deepEqual(flags('TEAM-001'), [], 'complete team');
  assert.deepEqual(flags('TEAM-002'), [], 'complete team with empty optional fields');
  assert.deepEqual(flags('TEAM-003'), ['incomplete_team']);
  assert.equal(teams.find((t) => t.alias === 'TEAM-004')?.members.length, 1, 'leader-only');
  assert.ok(teams.find((t) => t.alias === 'TEAM-004')?.members[0]?.leader);
  assert.deepEqual(flags('TEAM-005'), ['conflicting_team_fields']);
  assert.deepEqual(flags('TEAM-006'), ['missing_required_answer']);
  assert.ok(teams.every((t) => !t.code.includes('@')));
});

test('a missing required column fails; an empty required answer flags the team', () => {
  const header = EXPORT_HEADER.join(',');
  assert.throws(
    () => importCsv(fixtureCsv.replace(header, header.replace(',responsibility', ''))),
    /missing required columns: responsibility/,
  );
  const team6 = importCsv(fixtureCsv).teams.find((t) => t.alias === 'TEAM-006');
  assert.deepEqual(team6?.review, [
    { reason: 'missing_required_answer', detail: 'MEMBER-01.best_project' },
  ]);
});

test('the shipped rubric is the approved v2-2026-12 with the agreed weights', () => {
  assert.equal(shippedRubric.approved, true);
  assert.equal(shippedRubric.version, 'v2-2026-12');
  const weights = Object.fromEntries(shippedRubric.criteria.map((c) => [c.id, c.weight]));
  const feasibility = shippedRubric.criteria.find((c) => c.id === 'feasibility');
  assert.equal(feasibility?.label, 'Feasibility of the idea');
  for (const c of shippedRubric.criteria) {
    // prototype_plan is no longer asked: it may appear only as an optional extra source.
    if (c.definition.includes('prototype_plan')) {
      assert.match(c.definition, /team_idea, plus prototype_plan when present/u, c.id);
    }
    assert.ok(
      c.anchors.every((a) => !a.includes('prototype_plan')),
      c.id,
    );
  }
  assert.deepEqual(weights, {
    execution: 15,
    problem: 30,
    feasibility: 20,
    data_ai: 20,
    coverage: 15,
  });
});

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.ts'))
    .map((e) => relative(root, join(e.parentPath, e.name)))
    .sort();
}

test('docs/ARCHITECTURE.md code layout lists exactly the files in src/', async () => {
  const doc = await readFile(join(root, 'docs/ARCHITECTURE.md'), 'utf8');
  const block = /<!-- layout:start -->([\s\S]*?)<!-- layout:end -->/u.exec(doc)?.[1] ?? '';
  const listed = [...block.matchAll(/^(src\/\S+\.ts)\s/gmu)].map((m) => m[1]).sort();
  assert.deepEqual(listed, await listFiles(join(root, 'src')));
});

test('docs/PRIVACY.md field lists match src/core/schema.ts', async () => {
  const doc = await readFile(join(root, 'docs/PRIVACY.md'), 'utf8');
  const section = (name: string): string[] => {
    const body =
      new RegExp(`<!-- fields:${name} -->([\\s\\S]*?)<!-- /fields -->`, 'u').exec(doc)?.[1] ?? '';
    return [...body.matchAll(/`([a-z_0-9]+)`/gu)].map((m) => m[1]).sort();
  };
  assert.deepEqual(section('team-evidence'), [...TEAM_EVIDENCE_FIELDS].sort());
  assert.deepEqual(section('member-evidence'), [...MEMBER_EVIDENCE_FIELDS].sort());
  assert.deepEqual(section('mask-only'), [...MASK_ONLY_FIELDS].sort());
  assert.deepEqual(section('local-check'), [...LOCAL_CHECK_FIELDS].sort());
  assert.deepEqual(section('never-used'), [...NEVER_USED_FIELDS].sort());
});

test('no form-version logic or non-existent columns remain', async () => {
  const files = [
    ...(await listFiles(join(root, 'src'))),
    'README.md',
    ...(await readdir(join(root, 'docs'))).map((f) => `docs/${f}`),
  ];
  for (const file of files) {
    const text = await readFile(join(root, file), 'utf8');
    assert.ok(!/legacy-v1|extended-v1|formVersion|data_ai_plan|openrouter/iu.test(text), file);
  }
});
