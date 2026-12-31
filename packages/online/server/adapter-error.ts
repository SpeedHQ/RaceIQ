export type OnlineFailureCode = "offline" | "service_unavailable" | "policy_unavailable" | "policy_changed" | "not_connected" | "auth_failed" | "consent_required" | "rate_limited" | "invalid_response" | "unsupported_game" | "unsupported_recording_format" | "recording_too_large" | "f1_sanitization_failed" | "activity_identity_ambiguous" | "activity_owner_conflict" | "activity_revision_conflict" | "lap_owner_conflict" | "lap_identity_conflict"
  | "account_unavailable" | "not_invited" | "sharing_required" | "uploads_paused" | "upload_in_progress" | "not_found" | "invalid_request" | "name_taken" | "name_not_allowed" | "name_changed_recently" | "app_update_required";
const STATUS_BY_CODE: Record<OnlineFailureCode, number> = {
  offline: 503, service_unavailable: 503, policy_unavailable: 503, policy_changed: 409,
  not_connected: 403, auth_failed: 401, consent_required: 403, rate_limited: 429, invalid_response: 500,
  unsupported_recording_format:400,recording_too_large:413,
  unsupported_game: 400, f1_sanitization_failed: 400,
  activity_identity_ambiguous: 409,activity_owner_conflict:409,activity_revision_conflict:409,lap_owner_conflict:409,lap_identity_conflict:409,
  account_unavailable: 403, not_invited: 403, sharing_required: 403, uploads_paused: 503, upload_in_progress: 409, not_found: 404,
  invalid_request: 400, name_not_allowed: 400, name_taken: 409, name_changed_recently: 409,
  app_update_required: 403,
};
export class OnlineAdapterError extends Error {
  readonly status: number;
  readonly retryAfter: string | null;
  readonly code: OnlineFailureCode;
  readonly retryable: boolean;
  readonly responseStatus: number | null;
  constructor(code: OnlineFailureCode, retryable: boolean, retryAfter: string | null = null, responseStatus: number | null = null) {
    super(code);
    this.code = code;
    this.retryable = retryable;
    this.name = "OnlineAdapterError";
    this.status = STATUS_BY_CODE[code];
    this.retryAfter = retryAfter;
    this.responseStatus = responseStatus;
  }
}
