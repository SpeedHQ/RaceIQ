import type { OnlineErrorCode } from "@raceiq/online/contracts";
import type { OnlineMessages } from "../contracts/ui-host";

const errorMessages = {
  offline: "online_error_offline",
  service_unavailable: "online_error_service_unavailable",
  policy_unavailable: "online_error_policy_unavailable",
  policy_changed: "online_error_policy_changed",
  not_connected: "online_error_not_connected",
  auth_failed: "online_error_auth_failed",
  auth_cancelled: "online_error_auth_cancelled",
  consent_required: "online_error_consent_required",
  sharing_required: "online_error_sharing_required",
  stale_state: "online_error_stale_state",
  invalid_request: "online_error_invalid_request",
  preferences_failed: "online_error_preferences_failed",
  rate_limited: "online_error_rate_limited",
  unsupported_game: "online_error_unsupported_game",
  unknown_track: "online_error_unknown_track",
  unknown_car: "online_error_unknown_car",
  ineligible_lap: "online_error_ineligible_lap",
  mode_not_allowed: "online_error_mode_not_allowed",
  app_update_required: "online_error_app_update_required",
  capture_active: "online_error_capture_active",
  driver_identity_required: "online_error_driver_identity_required",
  mixed_driver_lap: "online_error_mixed_driver_lap",
  activity_identity_ambiguous: "online_error_activity_identity_ambiguous",
  activity_revision_conflict: "online_error_activity_revision_conflict",
  activity_owner_conflict: "online_error_activity_owner_conflict",
  lap_owner_conflict: "online_error_lap_owner_conflict",
  lap_identity_conflict: "online_error_lap_identity_conflict",
  f1_sanitization_failed: "online_error_f1_sanitization_failed",
  unsupported_recording_format: "online_error_unsupported_recording_format",
  recording_too_large: "online_error_recording_too_large",
  recording_not_ready: "online_error_recording_not_ready",
  validation_rejected: "online_error_validation_rejected",
  account_unavailable: "online_error_account_unavailable",
  not_invited: "online_error_not_invited",
  uploads_paused: "online_error_uploads_paused",
  upload_in_progress: "online_error_upload_in_progress",
  sign_ups_closed: "online_error_sign_ups_closed",
  banned: "online_error_banned",
  too_many_requests: "online_error_too_many_requests",
  not_found: "online_error_not_found",
  name_taken: "online_error_name_taken",
  name_not_allowed: "online_error_name_not_allowed",
  name_changed_recently: "online_error_name_changed_recently",
  unpublish_failed: "online_error_unpublish_failed",
  external_open_failed: "online_error_external_open_failed",
  internal_error: "online_error_internal_error",
} as const satisfies Record<OnlineErrorCode, keyof OnlineMessages>;
export function onlineErrorMessage(code: OnlineErrorCode, m: OnlineMessages): string {
  return m[errorMessages[code]]();
}

const refusalMessages: Record<string, (m: OnlineMessages) => string> = {
  file_mismatch: (m) => m.online_refusal_file_mismatch(),
  unreadable: (m) => m.online_refusal_unreadable(),
  not_ac_evo: (m) => m.online_refusal_not_ac_evo(),
  mode_not_allowed: (m) => m.online_refusal_mode_not_allowed(),
  not_one_lap: (m) => m.online_refusal_not_one_lap(),
  incomplete_lap: (m) => m.online_refusal_incomplete_lap(),
  invalid_lap: (m) => m.online_refusal_invalid_lap(),
  not_a_flying_lap: (m) => m.online_refusal_not_a_flying_lap(),
  unknown_car_or_track: (m) => m.online_refusal_unknown_car_or_track(),
  duplicate_lap: (m) => m.online_refusal_duplicate_lap(),
  fingerprint_mismatch: (m) => m.online_refusal_fingerprint_mismatch(),
  tampered: (m) => m.online_refusal_tampered(),
  check_failed: (m) => m.online_refusal_check_failed(),
  private_data: (m) => m.online_refusal_private_data(),
};
/** `reason` comes from the server, which may know reasons this version does not. */
export function refusalMessage(reason: string, m: OnlineMessages): string {
  return Object.hasOwn(refusalMessages, reason) ? refusalMessages[reason]!(m) : m.online_refusal_other();
}
