import type { IdentityEntry } from './identity.ts';

export type SourceKind = 'application' | 'cv' | 'github';

/** One piece of applicant evidence. `text` is raw until sanitizeSources() masks it. */
export interface Source {
  id: string;
  member: string | null;
  field: string;
  text: string;
  kind: SourceKind;
}

export interface Member {
  alias: string;
  email: string;
  leader: boolean;
}

export type ReviewReason =
  | 'incomplete_team'
  | 'missing_required_answer'
  | 'conflicting_team_fields'
  | 'member_rows_mismatch'
  | 'invalid_member_counts'
  | 'unrecognised_team_complete';

/** Why a team must go to a person instead of the model. `detail` names fields, never content. */
export interface ReviewFlag {
  reason: ReviewReason;
  detail: string;
}

export type AnswerLanguage = 'ar' | 'en' | 'mixed' | 'unknown';

export interface Team {
  /** Original team code. Local only; never sent to the model. */
  code: string;
  alias: string;
  members: Member[];
  identities: IdentityEntry[];
  sources: Source[];
  warnings: string[];
  review: ReviewFlag[];
  language: AnswerLanguage;
}

export interface ImportResult {
  teams: Team[];
  /**
   * Global identities (all except team names), so no team's text can leak another applicant's
   * name or contact details. Team names are team-scoped; see maskingIdentities().
   */
  identities: IdentityEntry[];
  /** Header warnings (unknown columns). Column names only, never applicant content. */
  warnings: string[];
}
