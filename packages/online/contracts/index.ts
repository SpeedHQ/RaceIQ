export type OnlineVisibility = "private" | "public";
export interface OnlineKeystore {
  getSecret(key: string): Promise<string>;
  setSecret(key: string, value: string): Promise<void>;
}
export type OnlinePreferences = { visibility: OnlineVisibility };
export type PolicyVersions = { termsVersion: string; privacyVersion: string };
export type OnlineErrorCode =
  | "offline" | "service_unavailable" | "policy_unavailable" | "policy_changed"
  | "not_connected" | "auth_failed" | "auth_cancelled" | "consent_required"
  | "stale_state" | "invalid_request" | "preferences_failed" | "sharing_required" | "rate_limited"
  | "unsupported_game" | "unknown_track" | "unknown_car" | "ineligible_lap" | "capture_active"
  | "driver_identity_required" | "mixed_driver_lap" | "activity_identity_ambiguous"
  | "activity_revision_conflict" | "activity_owner_conflict" | "lap_owner_conflict" | "lap_identity_conflict"
  | "f1_sanitization_failed" | "validation_rejected" | "account_unavailable"
  | "unsupported_recording_format" | "recording_too_large" | "recording_not_ready"
  | "not_invited" | "uploads_paused" | "upload_in_progress" | "sign_ups_closed" | "not_found"
  | "name_taken" | "name_not_allowed" | "name_changed_recently"
  | "no_channel" | "channel_cancelled" | "channel_failed" | "channel_expired"
  | "unpublish_failed" | "external_open_failed" | "internal_error";
export type OnlineError = {
  code: OnlineErrorCode;
  retryable: boolean;
  retryAfter: string | null;
};
export type OnlineTransportError = {
  kind: "transport";
  code: "backend_unreachable" | "invalid_response";
  retryable: boolean;
};
export type OnlinePolicy =
  | { status: "unavailable"; error: OnlineError | null }
  | { status: "available"; versions: PolicyVersions; termsUrl: string; privacyUrl: string };
export type OnlineConnection =
  | { status: "signed_out" }
  | { status: "signing_in"; flowId: string }
  | { status: "connected"; account: { userId: string; displayName: string; avatarUrl: string | null; discordUsername?: string | null } }
  | { status: "error"; error: OnlineError };
export type OnlineConsent =
  | { status: "not_accepted" }
  | { status: "accepted"; versions: PolicyVersions; acceptedAt: string }
  | { status: "required"; previousVersions: PolicyVersions | null };
export type OnlineSyncBlock =
  | "signed_out" | "consent_required" | "private" | "preferences_unconfirmed"
  | "offline" | "service_unavailable" | "account_unavailable";
export type OnlineSync = {
  status: "idle" | "running" | "paused" | "blocked";
  blockedBy: OnlineSyncBlock | null;
  queued: number | null;
  inFlight: number | null;
  rejected: number | null;
  lastSyncedAt: string | null;
  lastError: OnlineError | null;
};
export type OnlinePublication = {
  status: "none" | "pending" | "complete" | "failed" | "unavailable";
  error: OnlineError | null;
};
export type ChannelPlatform = "youtube" | "twitch" | "kick";
export type OnlineChannel = { id: string; name: string; url: string };
export type OnlineChannels = Record<ChannelPlatform, OnlineChannel | null>;
export type ChannelConnection =
  | { status: "idle" }
  | { status: "waiting"; platform: ChannelPlatform }
  | { status: "error"; platform: ChannelPlatform; error: OnlineError };
export type OnlineIdentity = {
  /** Private to the driver: never shared, logged or stored on this PC. */
  email: string | null;
  /** Only a Discord account has a name to go back to. */
  signedInWithDiscord: boolean;
  /** Whether the driver picked the name, instead of the one given at sign-up. */
  nameChosen: boolean;
  /** Until then the server refuses another name. */
  nextNameChangeAt: string | null;
  channels: OnlineChannels;
  /** Platforms the server can connect. */
  connectable: ChannelPlatform[];
  channelConnection: ChannelConnection;
};
export type OnlineState = {
  contractVersion: 1;
  revision: number;
  accountEpoch: string;
  service: "available" | "offline" | "unavailable";
  connection: OnlineConnection;
  /** Only invited drivers can upload during the pilot. `null` until the server has answered. */
  invited: boolean | null;
  /** The server blocked the signed-in account. Its data can still be downloaded and deleted. */
  accountBlocked: boolean;
  /** `null` until the server has answered for the signed-in driver. */
  identity: OnlineIdentity | null;
  policy: OnlinePolicy;
  consent: OnlineConsent;
  preferences: OnlinePreferences | null;
  persistedPreferences: OnlinePreferences | null;
  preferencePersistence: "unconfirmed" | "confirmed" | "pending" | "failed";
  uploadAllowed: boolean;
  sync: OnlineSync;
  publicationWithdrawal: OnlinePublication;
};
export type OnlineMutationContext = { expectedRevision: number; accountEpoch: string };
export type OnlineCommandResult =
  | { ok: true; state: OnlineState }
  | { ok: false; error: OnlineError; state: OnlineState };
export type ConnectInput = OnlineMutationContext & { browserReturnTo?: string };
export type ConnectResult =
  | { ok: true; state: OnlineState; authorizationUrl: string; flowId: string }
  | { ok: false; error: OnlineError; state: OnlineState };
export type ConsentInput = OnlineMutationContext & { acceptedPolicyVersions: PolicyVersions };
export type PreferencesInput = OnlineMutationContext & { preferences: OnlinePreferences };
export type CancelSignInInput = OnlineMutationContext & { flowId: string };
export type DisplayNameInput = OnlineMutationContext & { displayName: string | null };
export type ChannelInput = OnlineMutationContext & { platform: ChannelPlatform };
export type ConnectChannelResult =
  | { ok: true; state: OnlineState; authorizationUrl: string }
  | { ok: false; error: OnlineError; state: OnlineState };
export type ExportAccountResult = { ok: true; data: string } | { ok: false; error: OnlineError; state: OnlineState };
export type GameIdentityBinding = {
  id: string;
  gameId: string;
  sourceKind: string;
  nativeIdentity: string;
  confirmation: "native_verified" | "user_confirmed";
  revision: number;
};
export type DeliveryStatus =
  | "awaiting" | "queued" | "preparing" | "uploading" | "retry_wait" | "blocked" | "ambiguous"
  | "accepted" | "rejected" | "withdrawn" | "superseded";
export type ValidationStatus = "not_requested" | "pending" | "held" | "validated" | "rejected" | "not_ranked" | "unavailable";
export type PublicationStatus = "not_requested" | "pending" | "public" | "withdrawn" | "failed" | "unavailable";
export type UploadItem = {
  id: string;
  kind: "lap";
  gameId: string | null;
  lapId: number | null;
  lapGuid: string | null;
  trackId: string | null;
  carId: string | null;
  delivery: DeliveryStatus;
  admittedAt: string;
  updatedAt: string;
  settledAt: string | null;
  attemptCount: number | null;
  nextAttemptAt: string | null;
  acceptedAt: string | null;
  remoteJobId: string | null;
  validation: ValidationStatus;
  publication: PublicationStatus;
  /** Why the server refused the lap: one of the contract's refusal reasons. */
  refusalReason: string | null;
  /** Place on the board when the lap was accepted. */
  rank: number | null;
  error: OnlineError | null;
};
export type UploadPage = {
  schemaVersion: 2;
  accountEpoch: string;
  items: UploadItem[];
  nextCursor: string | null;
  observedAt: string;
  stale: boolean;
};
export type MetricTotals = {
  laps: number;
  positiveLaps: number;
  validLaps: number;
  drivenSeconds: number;
  validSeconds: number;
  distanceMeters: number | null;
  sessionTypeSeconds: { practice: number; qualifying: number; race: number; unknown: number };
  sessionsWithDuration: number;
  sessionsWithoutDuration: number;
};
export type ProfileCoverage = {
  identity: "complete" | "partial";
  driverAttribution: "complete" | "partial";
  sessionDuration: "complete" | "partial" | "unavailable";
  distance: "complete" | "partial" | "unavailable";
};
export type FavoriteEntity = { nativeId: string; name: string; seconds: number; laps: number };
export type DriverSummary = {
  metrics: MetricTotals;
  games: {
    gameId: string;
    metrics: MetricTotals;
    favoriteCar: FavoriteEntity | null;
    favoriteTrack: FavoriteEntity | null;
  }[];
};
export type LocalDriverContext = {
  basis: "positive_lap_time";
  other: { laps: number; seconds: number };
  mixed: { laps: number; seconds: number };
  unknown: { laps: number; seconds: number };
};
export type DriverSummaryResponse = {
  schemaVersion: 2;
  localRevision: number;
  generatedAt: string;
  summary: DriverSummary;
  coverage: ProfileCoverage;
  context: LocalDriverContext;
};
export type GameIdentityCandidate = {candidateId:string;gameId:string;sourceKind:string;expiresAt:string};
export type DriverBindingInput = OnlineMutationContext & {
  candidateId:string;
  confirmedByUser:true;
};
export type DriverBindingsSnapshot = { revision: number; bindings: GameIdentityBinding[];candidates:GameIdentityCandidate[] };
export type UploadPageInput = OnlineMutationContext & { view: "queue" | "history"; cursor: string | null; limit: number };
export type RemoveSharedLapInput = OnlineMutationContext & { remoteJobId: string };
export interface OnlineLocalPort {
  getDriverBindings(): Promise<DriverBindingsSnapshot>;
  setDriverBinding(input: DriverBindingInput): Promise<OnlineCommandResult>;
  getUploads(input: UploadPageInput): Promise<UploadPage>;
  /** Takes an accepted lap off the leaderboard. The local lap stays. */
  removeSharedLap(input: RemoveSharedLapInput): Promise<OnlineCommandResult>;
}
export interface RaceIqOnlinePort {
  getState(): Promise<OnlineState>;
  connect(input: ConnectInput): Promise<ConnectResult>;
  cancelSignIn(input: CancelSignInInput): Promise<OnlineCommandResult>;
  acceptConsent(input: ConsentInput): Promise<OnlineCommandResult>;
  setPreferences(input: PreferencesInput): Promise<OnlineCommandResult>;
  /** `null` goes back to the Discord name. */
  setDisplayName(input: DisplayNameInput): Promise<OnlineCommandResult>;
  connectChannel(input: ChannelInput): Promise<ConnectChannelResult>;
  /** Stops waiting for the browser, or forgets why connecting did not work. */
  cancelChannel(input: OnlineMutationContext): Promise<OnlineCommandResult>;
  disconnectChannel(input: ChannelInput): Promise<OnlineCommandResult>;
  /** Everything the server stores about the driver, as the text of a JSON file. */
  exportAccount(input: OnlineMutationContext): Promise<ExportAccountResult>;
  /** Deletes the online account and its laps. Local laps stay. */
  deleteAccount(input: OnlineMutationContext): Promise<OnlineCommandResult>;
  signOut(input: OnlineMutationContext): Promise<OnlineCommandResult>;
}
