import type { OnlineErrorCode } from "../contracts/index";
type OnlineCommandStatus=200|202|400|401|403|404|409|429|500|503;
const STATUS_BY_CODE: Partial<Record<OnlineErrorCode, OnlineCommandStatus>> = {
  invalid_request: 400, unsupported_game: 400, unknown_track: 400, unknown_car: 400, ineligible_lap: 400, mode_not_allowed: 400, name_not_allowed: 400,
  not_connected: 401, auth_failed: 401, auth_cancelled: 401,
  consent_required: 403, account_unavailable: 403, sharing_required: 403, not_invited: 403, sign_ups_closed: 403, banned: 403, app_update_required: 403,
  not_found: 404,
  name_taken: 409, name_changed_recently: 409, stale_state: 409, policy_changed: 409, upload_in_progress: 409, driver_identity_required: 409, mixed_driver_lap: 409, capture_active: 409, activity_identity_ambiguous: 409, activity_revision_conflict: 409, activity_owner_conflict: 409, lap_owner_conflict: 409, lap_identity_conflict: 409,
  rate_limited: 429, too_many_requests: 429,
  offline: 503, service_unavailable: 503, policy_unavailable: 503, preferences_failed: 503, uploads_paused: 503,
};
export function onlineErrorStatus(code: OnlineErrorCode): OnlineCommandStatus {
  return STATUS_BY_CODE[code] ?? 500;
}
