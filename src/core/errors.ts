/**
 * Typed failures. Messages are written by this codebase only and must never include
 * applicant content (names, answers, contact details). The reason code lets an operator
 * find the cause without printing data.
 */
export type ReasonCode =
  | 'barq_sharing_export'
  | 'unexpected_header'
  | 'missing_required_column'
  | 'duplicate_header'
  | 'csv_too_large'
  | 'row_count_out_of_range'
  | 'field_too_long'
  | 'missing_team_code'
  | 'duplicate_member_email'
  | 'missing_member_name'
  | 'conflicting_team_fields'
  | 'member_rows_mismatch'
  | 'invalid_member_counts'
  | 'privacy_identity_detected'
  | 'privacy_contact_detected'
  | 'provider_endpoint_invalid'
  | 'provider_remote_not_allowed'
  | 'provider_config_invalid'
  | 'provider_request_failed'
  | 'provider_http_error'
  | 'provider_response_invalid'
  | 'provider_response_too_large'
  | 'cv_requires_flag'
  | 'cv_remote_refused'
  | 'cv_unreadable'
  | 'github_url_invalid'
  | 'github_unavailable'
  | 'manifest_mismatch'
  | 'report_invalid'
  | 'grounding_invalid'
  | 'payload_too_large'
  | 'preview_not_approved'
  | 'retention_invalid'
  | 'data_dir_invalid'
  | 'run_invalid'
  | 'calibration_invalid'
  | 'benchmark_invalid'
  | 'analysis_invalid'
  | 'usage';

export class EvaluatorError extends Error {
  readonly code: ReasonCode;

  constructor(code: ReasonCode, message: string) {
    super(message);
    this.name = 'EvaluatorError';
    this.code = code;
  }
}

export function fail(code: ReasonCode, message: string): never {
  throw new EvaluatorError(code, message);
}

export function reasonOf(error: unknown): string {
  if (error instanceof EvaluatorError) return error.code;
  if (error instanceof Error) return error.name;
  return 'unknown';
}
