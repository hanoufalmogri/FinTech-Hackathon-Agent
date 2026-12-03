/**
 * The website's internal dashboard export, one row per member, team fields repeated.
 * This file is the single source of truth for how every column is used.
 * docs/PRIVACY.md is checked against it by tests/schema.test.ts.
 *
 * EXPORT_HEADER lists every column the tool knows, in the export's usual order. Column order
 * is not enforced. REQUIRED_COLUMNS must be present; unknown extra columns are ignored with a
 * warning and never read.
 */
export const EXPORT_HEADER = [
  'team_code',
  'team_name',
  'track',
  'challenge_1',
  'challenge_2',
  'team_status',
  'team_size',
  'members_registered',
  'team_complete',
  'team_idea',
  'prototype_plan',
  'worked_together_before',
  'worked_together_details',
  'team_file',
  'team_created_at',
  'is_leader',
  'name_ar',
  'name_en',
  'email',
  'mobile',
  'city',
  'academic_status',
  'university',
  'major',
  'employer',
  'job_title',
  'years_of_experience',
  'team_role',
  'responsibility',
  'skills',
  'best_project',
  'hackathon_experience',
  'fintech_experience',
  'profile_urls',
  'source',
  'consent_share_profile',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'referrer',
  'joined_at',
  'cv_attached',
] as const;

export type ExportColumn = (typeof EXPORT_HEADER)[number];
export type ExportRow = Record<ExportColumn, string>;

/** Team-level answers sent to the model (after masking). */
export const TEAM_EVIDENCE_FIELDS = [
  'team_idea',
  'prototype_plan',
  'worked_together_details',
  'track',
  'challenge_1',
  'challenge_2',
] as const satisfies readonly ExportColumn[];

/** Member-level answers sent to the model (after masking). */
export const MEMBER_EVIDENCE_FIELDS = [
  'team_role',
  'job_title',
  'responsibility',
  'skills',
  'best_project',
  'hackathon_experience',
  'fintech_experience',
] as const satisfies readonly ExportColumn[];

/** Read only to build the masking dictionary. Never sent to the model. */
export const MASK_ONLY_FIELDS = [
  'team_name',
  'name_ar',
  'name_en',
  'email',
  'mobile',
  'city',
  'university',
  'employer',
  'profile_urls',
] as const satisfies readonly ExportColumn[];

/** Read only for local structure and completeness checks. Never sent to the model. */
export const LOCAL_CHECK_FIELDS = [
  'team_code',
  'team_size',
  'members_registered',
  'team_complete',
  'is_leader',
] as const satisfies readonly ExportColumn[];

/**
 * Never read for evaluation. Prestige and demographic signals, recruitment/marketing data,
 * earlier human decisions, dates and attachment flags.
 */
export const NEVER_USED_FIELDS = [
  'team_status',
  'worked_together_before',
  'team_file',
  'team_created_at',
  'academic_status',
  'major',
  'years_of_experience',
  'source',
  'consent_share_profile',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'referrer',
  'joined_at',
  'cv_attached',
] as const satisfies readonly ExportColumn[];

/**
 * Answers a team must give to be evaluated (questions version 4). An empty required answer is a
 * data error: the team goes to human review and is never scored as "not enough evidence".
 */
export const REQUIRED_TEAM_ANSWERS = ['team_idea'] as const satisfies readonly ExportColumn[];

export const REQUIRED_MEMBER_ANSWERS = [
  'responsibility',
  'best_project',
] as const satisfies readonly ExportColumn[];

/**
 * Optional or no longer asked. Empty values are never a review flag, never a penalty, and add
 * no source. `prototype_plan` is no longer asked (v4) but is still used when an older row has it.
 */
export const OPTIONAL_ANSWERS = [
  'prototype_plan',
  'worked_together_details',
  'profile_urls',
  'team_file',
  'challenge_2',
  'team_role',
  'job_title',
  'employer',
  'skills',
] as const satisfies readonly ExportColumn[];

/** Columns that older exports may not have at all (added in questions version 4). */
export const OPTIONAL_COLUMNS = ['job_title'] as const satisfies readonly ExportColumn[];

/** Team fields that must be identical on every member row of a team. */
export const REPEATED_TEAM_FIELDS = [
  'team_name',
  'track',
  'challenge_1',
  'challenge_2',
  'team_status',
  'team_size',
  'members_registered',
  'team_complete',
  'team_idea',
  'prototype_plan',
  'worked_together_before',
  'worked_together_details',
  'team_file',
  'team_created_at',
] as const satisfies readonly ExportColumn[];

export type FieldUse = 'evidence' | 'mask_only' | 'local_check' | 'never_used';

export function fieldUse(column: ExportColumn): FieldUse {
  const lists: [FieldUse, readonly ExportColumn[]][] = [
    ['evidence', [...TEAM_EVIDENCE_FIELDS, ...MEMBER_EVIDENCE_FIELDS]],
    ['mask_only', MASK_ONLY_FIELDS],
    ['local_check', LOCAL_CHECK_FIELDS],
    ['never_used', NEVER_USED_FIELDS],
  ];
  const found = lists.find(([, columns]) => columns.includes(column));
  if (!found) throw new Error(`Unclassified export column: ${column}`);
  return found[0];
}

/** Columns the tool uses or masks. Missing any of them fails the import. */
export const REQUIRED_COLUMNS: readonly ExportColumn[] = [
  ...TEAM_EVIDENCE_FIELDS,
  ...MEMBER_EVIDENCE_FIELDS,
  ...MASK_ONLY_FIELDS,
  ...LOCAL_CHECK_FIELDS,
].filter((column) => !(OPTIONAL_COLUMNS as readonly string[]).includes(column));
