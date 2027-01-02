import {
	check,
	sqliteTable,
	text,
	integer,
	real,
	blob,
	index,
	unique,
	uniqueIndex,
	primaryKey,
	foreignKey,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { LapRejectReason, RunEndReason, RunPauseReason, RunState, RunVerdict } from "@raceiq/shared/racing/experiments/run";
import type { SessionEventBoundary, SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import type { DriverAttributionStint } from "@raceiq/shared/driver-attribution";
import type { DashboardDurationAttribution } from "@raceiq/shared/dashboard-input";
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import type { RaceResultEvidence, RaceResultOutcomeStatus, RaceResultProvenance } from "@raceiq/shared/racing/results/types";

export const profiles = sqliteTable("profiles", {
	id: integer("id").primaryKey({ autoIncrement: true }),
	name: text("name").notNull(),
	createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});
/** Singleton installation owner and global native-binding revision. */
export const localAccountOwner = sqliteTable("local_account_owner", {
	id: integer("id").primaryKey(),
	onlineUserId: text("online_user_id"),
	bindingRevision: integer("binding_revision").notNull().default(0),
	createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (table) => [
	check("local_account_owner_singleton_check", sql`${table.id} = 1`),
	check("local_account_owner_binding_revision_check", sql`${table.bindingRevision} >= 0`),
]);

/** Explicit native-game identities bound to this installation's local user. */
export const localGameBindings = sqliteTable("local_game_bindings", {
	id: text("id").primaryKey(),
	gameId: text("game_id").notNull().unique(),
	sourceKind: text("source_kind").notNull(),
	nativeIdentity: text("native_identity").notNull(),
	confirmation: text("confirmation", { enum: ["native_verified", "user_confirmed"] }).notNull(),
	revision: integer("revision").notNull(),
	updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
}, (table) => [check("local_game_bindings_revision_check", sql`${table.revision} > 0`)]);


/** Original source footprint survives local session and recording deletion. */
export const originalActivitySources = sqliteTable("original_activity_sources", {
	originalActivityId: text("original_activity_id").primaryKey(),
	sourceRevision: text("source_revision").notNull(),
	originalLapGuidsJson: text("original_lap_guids_json").notNull(),
	nativeSourceHash: text("native_source_hash"),
	ownerUserId: text("owner_user_id"),
	origin: text("origin", { enum: ["native_capture", "verified_portable"] }).notNull(),
	claimable: integer("claimable", { mode: "boolean" }).notNull().default(false),
});

export const originalActivitySourceLaps = sqliteTable("original_activity_source_laps", {
	lapGuid: text("lap_guid").primaryKey(),
	originalActivityId: text("original_activity_id"),
	ownerUserId: text("owner_user_id"),
	sourceRevision: text("source_revision"),
}, (table) => [index("original_activity_source_laps_activity_idx").on(table.originalActivityId)]);

export const originalActivityRepresentations = sqliteTable("original_activity_representations", {
	sessionId: integer("session_id").primaryKey().references(() => sessions.id, { onDelete: "cascade" }),
	originalActivityId: text("original_activity_id").notNull(),
	sourceRevision: text("source_revision").notNull(),
	origin: text("origin", { enum: ["native_capture", "verified_portable"] }).notNull(),
});

/** Only the live pipeline may attest closure, after draining every lap write. */
export const nativeOriginalSourceClosures = sqliteTable("native_original_source_closures", {
	sessionId: integer("session_id").primaryKey().references(() => sessions.id, { onDelete: "cascade" }),
	originalActivityId: text("original_activity_id").notNull(),
	sourceRevision: text("source_revision").notNull(),
	lapCount: integer("lap_count").notNull(),
	gapCount: integer("gap_count").notNull(),
});

export const nativeGameIdentities = sqliteTable("native_game_identities", {
	gameId: text("game_id").primaryKey(),
});
export const nativeTrackIdentities = sqliteTable("native_track_identities", {
	gameId: text("game_id").notNull().references(() => nativeGameIdentities.gameId, { onDelete: "cascade" }),
	trackId: text("track_id").notNull(),
}, (table) => [primaryKey({ columns: [table.gameId, table.trackId] })]);
export const nativeCarIdentities = sqliteTable("native_car_identities", {
	gameId: text("game_id").notNull().references(() => nativeGameIdentities.gameId, { onDelete: "cascade" }),
	carId: text("car_id").notNull(),
}, (table) => [primaryKey({ columns: [table.gameId, table.carId] })]);
export const onlineFastestComboLaps = sqliteTable("online_fastest_combo_laps", {
	gameId: text("game_id").notNull().references(() => nativeGameIdentities.gameId),
	trackId: text("track_id").notNull(),
	carId: text("car_id").notNull(),
	lapId: integer("lap_id").references(() => laps.id, { onDelete: "set null" }),
	lapTimeMs: integer("lap_time_ms"),
}, (table) => [
	primaryKey({ columns: [table.gameId, table.trackId, table.carId] }),
	unique("online_fastest_combo_selected_lap_unique").on(table.lapId),
	index("online_fastest_combo_lap_idx").on(table.lapId),
	foreignKey({ columns: [table.gameId, table.trackId], foreignColumns: [nativeTrackIdentities.gameId, nativeTrackIdentities.trackId] }),
	foreignKey({ columns: [table.gameId, table.carId], foreignColumns: [nativeCarIdentities.gameId, nativeCarIdentities.carId] }),
]);
export const onlineFastestLapInitialization = sqliteTable("online_fastest_lap_initialization", {
	id: integer("id").primaryKey(),
	lastCheckedLapId: integer("last_checked_lap_id").notNull().default(0),
	complete: integer("complete", { mode: "boolean" }).notNull().default(false),
});
export const onlineLegacyUploadConversionState = sqliteTable("online_legacy_upload_conversion_state", {
	id: integer("id").primaryKey(),
	complete: integer("complete", { mode: "boolean" }).notNull().default(false),
});
export const onlineRecordingSources = sqliteTable("online_recording_sources", {
	sessionId: integer("session_id").primaryKey().references(() => sessions.id, { onDelete: "cascade" }),
	generation: integer("generation").notNull().default(1),
	reprocessPending: integer("reprocess_pending", { mode: "boolean" }).notNull().default(false),
	reprocessToken: text("reprocess_token"),
}, (table) => [
	check("online_recording_sources_generation_check", sql`${table.generation} > 0`),
	check("online_recording_sources_reprocess_pending_check", sql`${table.reprocessPending} IN (0,1)`),
]);




// Server-only credentials. Never include these tables in dashboard exports.
export const dashboardAccess = sqliteTable("dashboard_access", {
  id: integer("id").primaryKey(),
  mode: text("mode", { enum: ["pending", "enabled", "disabled"] }).notNull(),
  passwordHash: text("password_hash"),
  revision: integer("revision").notNull().default(0),
  networkJson: text("network_json"),
  upgrade: integer("upgrade", { mode: "boolean" }),
});

export const dashboardSessions = sqliteTable("dashboard_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  csrf: text("csrf").notNull(),
  generation: text("generation").notNull(),
  expiresAt: integer("expires_at").notNull(),
});
export const dashboardAuthMethod = sqliteTable("dashboard_auth_method", {
	id: integer("id").primaryKey(),
	method: text("method", { enum: ["discord", "password", "none"] }).notNull(),
}, (table) => [check("dashboard_auth_method_singleton_check", sql`${table.id} = 1`)]);

export const tunes = sqliteTable(
	"tunes",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		gameId: text("game_id").notNull(),
		name: text("name").notNull(),
		author: text("author").notNull(),
		carId: text("car_id").notNull(),
		category: text("category").notNull(),
		trackId: text("track_id"),
		description: text("description").notNull().default(""),
		strengths: text("strengths"),
		weaknesses: text("weaknesses"),
		bestTracks: text("best_tracks"),
		strategies: text("strategies"),
		settings: text("settings").notNull(),
		unitSystem: text("unit_system").notNull().default("metric"), // 'metric' | 'imperial'
		source: text("source").notNull().default("user"),
		catalogId: text("catalog_id"),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
		updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => ({
		carIdx: index("idx_tunes_car").on(table.carId),
		gameCarIdx: index("idx_tunes_game_car").on(table.gameId, table.carId),
	}),
);

/** Game-native identities and names discovered at runtime. */
export const discoveredCars = sqliteTable(
	"discovered_cars",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		gameId: text("game_id").notNull(),
		carId: text("car_id").notNull(),
		name: text("name").notNull(),
		model: text("model").notNull().default(""),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => [unique().on(table.gameId, table.carId)],
);

/** Tracks discovered at runtime, including native layout metadata. */
export const discoveredTracks = sqliteTable(
	"discovered_tracks",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		gameId: text("game_id").notNull(),
		trackId: text("track_id").notNull(),
		name: text("name").notNull(),
		trackName: text("track_name"),
		trackConfiguration: text("track_configuration"),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => [unique().on(table.gameId, table.trackId)],
);


export const sessions = sqliteTable(
	"sessions",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		carId: text("car_id").notNull(),
		trackId: text("track_id").notNull(),
		gameId: text("game_id").notNull(),
		sessionType: text("session_type"),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
		sourceEventId: text("source_event_id"),
		eventBoundary: text("event_boundary").$type<SessionEventBoundary>(),
		notes: text("notes"),
		rawFile: text("raw_file"),
		downsampledFrequencyHz: integer("downsampled_frequency_hz"),
		isFavorite: integer("is_favorite", { mode: "boolean" }).notNull().default(false),
		lapDetectorVersion: text("lap_detector_version"),
		// Null while the session has no parked frames to calibrate suspension colors from (migration v105).
		suspensionIdle: text("suspension_idle", { mode: "json" }).$type<SuspensionIdle>(),
		// Runtime telemetry identity snapshot attached at first persisted capture (migration v54).
		// Null for rows inserted before that migration.
		catalogVersion: text("catalog_version"),
		catalogHash: text("catalog_hash"),
		catalogSchemaVersion: text("catalog_schema_version"),
		parserVersion: text("parser_version"),
		resolverVersion: text("resolver_version"),
		derivationVersion: text("derivation_version"),
		captureFormatVersion: integer("capture_format_version"),
		captureFrameClock: text("capture_frame_clock", { enum: ["capture_utc", "unknown"] }),
		captureClockAnchorJson: text("capture_clock_anchor_json"),
		/** Restored only from a full portable source whose native digest and GUID membership were verified. */
		verifiedOriginalDurationJson: text("verified_original_duration_json"),
		// Cloud lap imports retain archive attribution independently of local account.
		sourceAuthorUserId: text("source_author_user_id"),
		sourceAuthorDisplayName: text("source_author_display_name"),
		cloudImportOrigin: text("cloud_import_origin"),
		cloudImportLapId: text("cloud_import_lap_id"),
		cloudImportSessionKey: integer("cloud_import_session_key"),
		cloudImportSessionUid: text("cloud_import_session_uid"),
		cloudImportSourceLapIndex: integer("cloud_import_source_lap_index"),
		cloudImportSourceSessionKey: integer("cloud_import_source_session_key"),
		sourceFrameFormat: text("source_frame_format"),
		sourceFrameVersion: text("source_frame_version"),
		cloudImportSetupPath: text("cloud_import_setup_path"),
		cloudImportSetupFileName: text("cloud_import_setup_file_name"),
		// Container layout is independent of sparse codec eligibility/version.
		captureLayoutVersion: integer("capture_layout_version"),
		captureManifestFile: text("capture_manifest_file"),
		// Layout 2 stores independent gzip members; the manifest remains a JSON path.
		captureArchiveFile: text("capture_archive_file"),
		// How this session's telemetry was obtained (migration v43). NULL = recorded
		// live from the game. 'motec' = transcoded from a MoTeC .ld export, where the
		// racing line is dead-reckoned rather than logged — see packages/backend-core/motec/.
		source: text("source"),
		ownership: text("ownership").$type<SessionOwnership>().notNull().default("mine"),
		ownerUserId: text("owner_user_id"),
		originalActivityId: text("original_activity_id"),
		recordingOrigin: text("recording_origin", { enum: ["native_capture", "imported", "unknown"] }).notNull().default("unknown"),
		recordingInstallationId: text("recording_installation_id"),
		originalSourceRevision: text("original_source_revision"),
		nativeCaptureOrigin: integer("native_capture_origin", { mode: "boolean" }).notNull().default(false),
		driverAttributionStints: text("driver_attribution_stints", { mode: "json" }).$type<DriverAttributionStint[]>(),
		driverAttribution: text("driver_attribution", { enum: ["Self", "Other", "Mixed", "Unknown"] }),
	},
	(table) => [
		index("idx_sessions_game_car_id").on(table.gameId, table.carId),
		index("idx_sessions_game_track_id").on(table.gameId, table.trackId),
		index("idx_sessions_original_activity").on(table.originalActivityId),
		index("idx_sessions_online_board_backfill").on(table.ownerUserId, table.ownership, table.gameId, table.trackId, table.carId, table.id).where(sql`${table.ownerUserId} IS NOT NULL`),
		check("sessions_event_boundary_check", sql`${table.eventBoundary} IN ('start','join')`),
	],
);
export const sessionResults = sqliteTable(
	"session_results",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		sessionId: integer("session_id")
			.notNull()
			.references(() => sessions.id, { onDelete: "cascade" }),
		processorVersion: text("processor_version").notNull().default("race-result-v2"),
		sessionType: text("session_type").notNull().default("unknown"),
		classification: text("classification").notNull().default("unknown"),
		outcomeStatus: text("outcome_status").$type<RaceResultOutcomeStatus>().notNull().default("unavailable"),
		finishingPosition: integer("finishing_position"),
		qualifyingPosition: integer("qualifying_position"),
		isPodium: integer("is_podium", { mode: "boolean" }),
		isFastestLap: integer("is_fastest_lap", { mode: "boolean" }),
		pitCount: integer("pit_count").notNull().default(0),
		tyreStrategy: text("tyre_strategy", { mode: "json" }).$type<unknown>(),
		fuelStrategy: text("fuel_strategy", { mode: "json" }).$type<unknown>(),
		provenance: text("provenance", { mode: "json" }).$type<RaceResultProvenance>(),
		reasons: text("reasons", { mode: "json" }).$type<string[]>(),
		evidence: text("evidence", { mode: "json" }).$type<RaceResultEvidence>(),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
		updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => [
		unique().on(table.sessionId),
		index("idx_session_results_session").on(table.sessionId),
	],
);

export const pitEvents = sqliteTable(
	"pit_events",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		resultId: integer("result_id")
			.notNull()
			.references(() => sessionResults.id, { onDelete: "cascade" }),
		sequence: integer("sequence").notNull(),
		eventType: text("event_type").notNull().default("pit"),
		positionBefore: integer("position_before"),
		positionAfter: integer("position_after"),
		lapNumber: integer("lap_number"),
		elapsedSeconds: real("elapsed_seconds"),
		durationSeconds: real("duration_seconds"),
		service: text("service").notNull().default("unknown"),
		tyreChange: text("tyre_change", { mode: "json" }).$type<unknown>(),
		fuelAdded: real("fuel_added"),
		fuelBefore: real("fuel_before"),
		fuelAfter: real("fuel_after"),
		linkage: text("linkage").notNull().default("unknown"),
		source: text("source", { mode: "json" }).$type<unknown>(),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => [
		unique().on(table.resultId, table.sequence),
		index("idx_pit_events_result").on(table.resultId, table.sequence),
	],
);


export const laps = sqliteTable(
	"laps",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		sessionId: integer("session_id")
			.notNull()
			.references(() => sessions.id, { onDelete: "cascade" }),
		lapNumber: integer("lap_number").notNull(),
		lapTime: real("lap_time").notNull(),
        timingSource: text("timing_source").$type<"native" | "derived-boundary" | null>(),
		isValid: integer("is_valid", { mode: "boolean" }).notNull().default(true),
		isFavorite: integer("is_favorite", { mode: "boolean" }).notNull().default(false),
		classification: text("classification").$type<LapClassification | null>(),
		invalidReason: text("invalid_reason"),
		notes: text("notes"),
		profileId: integer("profile_id").references(() => profiles.id),
		pi: integer("pi"),
		carSetup: text("car_setup"), // JSON snapshot of F1CarSetup
		tuneId: integer("tune_id").references(() => tunes.id, {
			onDelete: "set null",
		}),
		// Ordered, source-defined sector times. Sector count is session/layout
		// data and is deliberately not constrained to three (GitHub #134).
		sectorTimes: text("sector_times", { mode: "json" }).$type<number[]>(),
		totalTimeMs: integer("total_time_ms"),
		sectorTimesMs: text("sector_times_ms", { mode: "json" }).$type<number[]>(),
		recordedAt: text("recorded_at"),
		sourceFinishedAt: text("source_finished_at"),
		// Game-defined splits when they differ from the RaceIQ sectors above
		// (iRacing reports 2-6 per track); null when the game has none.
		nativeSectorTimes: text("native_sector_times", { mode: "json" }).$type<number[]>(),
		rawByteOffset: integer("raw_byte_offset"),
		rawFrameCount: integer("raw_frame_count"),
		captureChunkId: text("capture_chunk_id"),
		sourceFrameStart: integer("source_frame_start"),
		sourceFrameCount: integer("source_frame_count"),
		catalogVersion: text("catalog_version"),
		catalogHash: text("catalog_hash"),
		catalogSchemaVersion: text("catalog_schema_version"),
		parserVersion: text("parser_version"),
		resolverVersion: text("resolver_version"),
		derivationVersion: text("derivation_version"),
		// Explicit experiment link (migration v25). Stamped at insert when
		// the lap matches the open experiment run, so an experiment can span many
		// race sessions. The `.references()` here is
		// type-level intent only — migration v25 adds a plain nullable column with
		// NO runtime FK (SQLite can't ALTER-ADD a column with inline REFERENCES),
		// so there is no ON DELETE SET NULL cascade in the actual DB.
		experimentId: integer("experiment_id").references(
			() => experiments.id,
			{ onDelete: "set null" },
		),
		experimentVersionId: integer("experiment_version_id"),
		/** Run that collected this lap. Set with a null version while the setup is unconfirmed. */
		experimentRunId: integer("experiment_run_id"),
		experimentOuting: integer("experiment_outing"),
		// User flag (migration v30): 1 = manually excluded from the tuning
		// aggregate (beyond the auto-outlier rule). Nullable; null/0 = included.
		experimentExcluded: integer("experiment_excluded"),
		// Source of the exclusion decision (migration v34): 'auto' | 'manual' | NULL.
		// 'manual' pins the lap so the auto-exclude reconciliation pass
		// (packages/experiments/auto-exclude.ts) never touches it; 'auto' means the
		// fastest-5 rule owns the state pair and may flip it on a later lap save.
		experimentExcludedSource: text("experiment_excluded_source"),
		// Persisted per-lap metrics (migration v32), derived once from the lap's
		// telemetry and cached here so the tuning workspace / lap-metrics endpoint
		// never re-decode every lap's frames on each read. Null = not yet computed
		// (lazily filled on first read) or no usable telemetry channel.
		fuelPerLap: real("fuel_per_lap"),
		tyreWear: real("tyre_wear"),
		sourceClockDomain: text("source_clock_domain"),
		sourceLapStartMs: real("source_lap_start_ms"),
		sourceLapEndMs: real("source_lap_end_ms"),
		lapGuid: text("lap_guid"),
		driverAttributionStints: text("driver_attribution_stints", { mode: "json" }).$type<DriverAttributionStint[]>(),
		driverAttribution: text("driver_attribution", { enum: ["Self", "Other", "Mixed", "Unknown"] }),
		onlineEvaluatedAt: text("online_evaluated_at"),
		onlineUploadResult: text("online_upload_result"),
		onlineUploadedAt: text("online_uploaded_at"),
		onlineResultAt: text("online_result_at"),
		onlineAccountId: text("online_account_id"),
		onlineIdempotencyKey: text("online_idempotency_key"),
		onlineIdentityJson: text("online_identity_json"),
		onlinePayloadFingerprint: text("online_payload_fingerprint"),
		onlineReservationToken: text("online_reservation_token"),
		onlineRemoteJobId: text("online_remote_job_id"),
		onlineRetryAfter: text("online_retry_after"),
		onlineUploadBlockedReason: text("online_upload_blocked_reason"),
		onlineServerStatus: text("online_server_status"),
		onlineServerReason: text("online_server_reason"),
		onlineRank: integer("online_rank"),
		// Migration v85. NULL = not derived yet, "" = derived and the source
		// reported no compound, otherwise the source's own compound string.
		tyreCompound: text("tyre_compound"),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => ({
		sessionIdx: index("idx_laps_session").on(table.sessionId),
		experimentIdx: index("idx_laps_experiment").on(table.experimentId),
		guidIdx: index("idx_laps_guid").on(table.lapGuid),
		canonicalGuidIdx: index("idx_laps_guid_canonical").on(sql`lower(${table.lapGuid})`),
	}),
);
/** Durable reconciliation records distinguish resolved originals from held imports. */
export const lapGuidReconciliation = sqliteTable("lap_guid_reconciliation", {
	lapId: integer("lap_id").primaryKey().references(() => laps.id, { onDelete: "cascade" }),
	lapGuid: text("lap_guid"),
	sourceGuid: text("source_guid"),
	status: text("status", { enum: ["resolved", "held_ambiguous"] }).notNull(),
}, (table) => [index("idx_lap_guid_reconciliation_canonical").on(sql`lower(${table.lapGuid})`)]);
export const sessionCaptureSplitJobs = sqliteTable("session_capture_split_jobs", {
	sessionId: integer("session_id").primaryKey().references(() => sessions.id, { onDelete: "cascade" }),
	jobId: text("job_id").notNull().unique(),
	attemptId: integer("attempt_id").notNull().default(1),
		sequence: integer("sequence").notNull().default(0),
	pendingSourceRevision: text("pending_source_revision").notNull(),
	sourcePath: text("source_path").notNull(),
	stagingPath: text("staging_path"),
	status: text("status", { enum: ["queued", "splitting", "verifying", "publishing", "ready", "failed"] }).notNull(),
	errorCode: text("error_code"),
	errorMessage: text("error_message"),
		processedSourceFrames: integer("processed_source_frames"),
		totalSourceFrames: integer("total_source_frames"),
		completedLapArtifacts: integer("completed_lap_artifacts").notNull().default(0),
		totalLapArtifacts: integer("total_lap_artifacts").notNull().default(0),
	createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});

/** Mutable capture progress; archive members below are immutable after commit. */
export const liveCaptures = sqliteTable("live_captures", {
	sessionId: integer("session_id").primaryKey().references(() => sessions.id, { onDelete: "cascade" }),
	captureEpoch: text("capture_epoch").notNull().unique(),
	attempt: text("attempt").notNull(),
	sourcePath: text("source_path").notNull(),
	sourceDevice: text("source_device"),
	sourceInode: text("source_inode"),
	archivePath: text("archive_path").notNull(),
	generation: integer("generation").notNull().default(0),
	committedArchiveLength: integer("committed_archive_length").notNull().default(0),
	sourceByteLength: integer("source_byte_length").notNull().default(0),
	sourceRecordCount: integer("source_record_count").notNull().default(0),
	sourceDurableWatermark: integer("source_durable_watermark").notNull().default(0),
	metadataDurableWatermark: integer("metadata_durable_watermark").notNull().default(0),
	durableSequence: integer("durable_sequence").notNull().default(0),
	status: text("status", { enum: ["recording", "finalizing", "sealed", "failed", "recovering"] }).notNull(),
	error: text("error"),
});

export const liveCaptureMembers = sqliteTable("live_capture_members", {
	captureEpoch: text("capture_epoch").notNull().references(() => liveCaptures.captureEpoch, { onDelete: "cascade" }),
	generation: integer("generation").notNull(),
	lapId: integer("lap_id").references(() => laps.id, { onDelete: "set null" }),
	ownershipRevision: integer("ownership_revision").notNull(),
	descriptor: text("descriptor").notNull(),
	verification: text("verification").notNull(),
}, (table) => ({
	identity: primaryKey({ columns: [table.captureEpoch, table.generation] }),
	lapIdentity: uniqueIndex("live_capture_member_lap_idx").on(table.lapId),
}));

/** Recovery journal is persisted before its watermark can enter a publication. */
export const liveCaptureJournal = sqliteTable("live_capture_journal", {
	captureEpoch: text("capture_epoch").notNull().references(() => liveCaptures.captureEpoch, { onDelete: "cascade" }),
	sequence: integer("sequence").notNull(),
	sourceByteEnd: integer("source_byte_end").notNull(),
	payload: text("payload").notNull(),
}, (table) => ({
	identity: primaryKey({ columns: [table.captureEpoch, table.sequence] }),
}));

export const tuneAssignments = sqliteTable(
	"tune_assignments",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		gameId: text("game_id").notNull(),
		carId: text("car_id").notNull(),
		trackId: text("track_id").notNull(),
		tuneId: integer("tune_id")
			.notNull()
			.references(() => tunes.id, { onDelete: "cascade" }),
	},
	(table) => ({
		gameCarTrackUnique: uniqueIndex("idx_assignments_identity").on(table.gameId, table.carId, table.trackId).where(sql`${table.carId} != '' AND ${table.trackId} != ''`),
		tuneIdx: index("idx_assignments_tune").on(table.tuneId),
	}),
);

export const trackCorners = sqliteTable(
	"track_corners",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		trackId: text("track_id").notNull(),
		gameId: text("game_id").notNull(),
		cornerIndex: integer("corner_index").notNull(),
		label: text("label").notNull(),
		distanceStart: real("distance_start").notNull(),
		distanceEnd: real("distance_end").notNull(),
		isAuto: integer("is_auto", { mode: "boolean" }).notNull().default(true),
	},
	(table) => ({
		trackIdx: index("idx_corners_track").on(table.trackId),
		trackCornerUnique: uniqueIndex("idx_corners_identity").on(table.trackId, table.gameId, table.cornerIndex).where(sql`${table.trackId} != ''`),
	}),
);

export const lapAnalyses = sqliteTable(
	"lap_analyses",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		lapId: integer("lap_id")
			.notNull()
			.references(() => laps.id, { onDelete: "cascade" }),
		analysis: text("analysis").notNull(),
		inputTokens: integer("input_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		costUsd: real("cost_usd").notNull().default(0),
		durationMs: integer("duration_ms").notNull().default(0),
		model: text("model").notNull().default(""),
		staleReason: text("stale_reason"),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => [unique().on(table.lapId)],
);

/**
 * Cached racing-line spread trace for a tuning session's clean lap pool. The
 * /line-spread endpoint decodes every clean lap and runs computeLineSpreadTrace
 * over all of them — expensive at 50 laps. The result is deterministic per
 * (session, clean-lap set), so cache the computed trace JSON keyed by the
 * tuning session id + a hash of the sorted clean lap ids (+ an algo version, so
 * a computeLineSpreadTrace change invalidates old rows). A changed lap set (a
 * lap excluded/added) yields a new hash and recomputes.
 */
export const lineSpreadCache = sqliteTable(
	"line_spread_cache",
	{
		experimentId: integer("experiment_id").notNull(),
		lapSetHash: text("lap_set_hash").notNull(),
		trace: text("trace").notNull(),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => [primaryKey({ columns: [table.experimentId, table.lapSetHash] })],
);

export const racingLineCache = sqliteTable(
	"racing_line_cache",
	{
		gameId: text("game_id").notNull(),
		trackId: text("track_id").notNull(),
		carId: text("car_id").notNull(),
		lapSetHash: text("lap_set_hash").notNull(),
		algorithmVersion: integer("algorithm_version").notNull(),
		filePath: text("file_path").notNull(),
		computedAt: text("computed_at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.gameId, table.trackId, table.carId] })],
);

export const racingLineLaps = sqliteTable(
	"racing_line_laps",
	{
		lapId: integer("lap_id").notNull().references(() => laps.id, { onDelete: "cascade" }),
		gameId: text("game_id").notNull(),
		trackId: text("track_id").notNull(),
		carId: text("car_id").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.lapId, table.gameId, table.trackId, table.carId] }),
		index("idx_racing_line_laps_line").on(table.gameId, table.trackId, table.carId),
	],
);

/**
 * Community tunes synced from the SpeedHQ CDN (Cloudflare Pages).
 * Populated by a replace-all sync per game_id — see packages/backend-core/tunes/community-sync.ts.
 * The catalog endpoint merges these rows with the built-in JSON catalog.
 * strengths/weaknesses/bestTracks/strategies are intentionally not persisted;
 * community cards render from name/author/category/description/settings only.
 */
export const communityTunes = sqliteTable(
	"community_tunes",
	{
		id: text("id").primaryKey(),
		gameId: text("game_id").notNull(),
		carId: text("car_id").notNull(),
		trackId: text("track_id"),
		name: text("name").notNull(),
		author: text("author").notNull(),
		category: text("category").notNull(),
		description: text("description").notNull().default(""),
		sourceName: text("source_name").notNull().default(""),
		settings: text("settings").notNull(),
		syncedAt: text("synced_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => [index("idx_community_tunes_game").on(table.gameId)],
);

/**
 * Tuning sessions — the Setup Engineer "front door" (plan §6a). A tuning
 * session is the parent container for the Setup IQ loop: it owns the base
 * setup, the stints driven, and (later phases) the setup versions v1..vN.
 *
 * Car/track identities use native string IDs. Names and baseSetupPath retain
 * the labels and source setup path supplied by the session's origin.
 */
export const experiments = sqliteTable(
	"experiments",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		// Per-game display number, counted from 1 and independent of the raw
		// autoincrement id (which churns) and of race/telemetry sessions.
		seq: integer("seq").notNull().default(1),
		gameId: text("game_id").notNull(),
		name: text("name").notNull(),
		carId: text("car_id"),
		trackId: text("track_id"),
		carName: text("car_name"),
		trackName: text("track_name"),
		baseSetupPath: text("base_setup_path"),
		// The checked-out version. Chat uses only its attached laps; null means
		// the base/unversioned scope, never an implicit latest-version selection.
		// Not a hard FK so versions can be archived independently.
		headVersionId: integer("head_version_id"),
		status: text("status").notNull().default("active"), // 'active' | 'archived'
		// What the experiment is varying RIGHT NOW (migration v39): 'car' or
		// 'driver'. Mutable — a driver fixes a balance problem and then moves
		// on to technique within the same car/track experiment. It steers what
		// the workspace offers and what `kind` the next version gets; it never
		// rewrites the kind of versions already recorded. Every switch is
		// appended to experiment_focus_events.
		//
		// Values intentionally differ from experimentVersions.kind
		// ('setup'|'drill') — mode and arm are different levels and must not
		// share a vocabulary. See packages/shared/racing/experiments/focus.ts.
		focus: text("focus").notNull().default("car"), // 'car' | 'driver'
		notes: text("notes"),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
		updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => ({
		gameIdx: index("idx_experiments_game").on(table.gameId),
	}),
);

/**
 * Focus ledger (migration v39) — one row per focus switch, including the
 * experiment's opening focus.
 *
 * `experiments.focus` alone only answers "what now"; a session that went setup
 * → driving → setup reads as a flat list of arms without it. The ledger records
 * when the driver changed what they were working on and (optionally) which
 * version node they were sitting on at the time, so the version tree can be
 * annotated with where each focus era began.
 *
 * Append-only by construction: nothing updates a row, and a switch to the focus
 * already active is not recorded (see setExperimentFocus).
 */
export const experimentFocusEvents = sqliteTable(
	"experiment_focus_events",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		experimentId: integer("experiment_id")
			.notNull()
			.references(() => experiments.id, { onDelete: "cascade" }),
		focus: text("focus").notNull(), // 'car' | 'driver'
		// The head version when the switch happened, so the tree can show where
		// a focus era started. Soft ref (not an FK) to match headVersionId: a
		// version can be archived independently of the ledger entry naming it.
		fromVersionId: integer("from_version_id"),
		// Why the driver switched, when they said so. Free text, never inferred.
		note: text("note"),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => ({
		experimentIdx: index("idx_experiment_focus_events_experiment").on(table.experimentId),
	}),
);

/**
 * Tuning tests — the setup versions under evaluation inside a tuning session
 * (plan §2). One row per setup being tested: v1 "base" is seeded from the
 * session's baseSetupPath on session create, and each Save & recommend appends
 * v(N+1) with the applied diff + the newly written setup file.
 *
 * `appliedChanges` is a JSON blob of `TestChange[]` (packages/shared/racing/experiments/types.ts) — a
 * discriminated union on `kind`, either a setup knob edit from the autotune
 * engine or a driving drill. `parentVersionId` links a version to the one it was
 * derived from (self-referential; not a hard FK so a parent can be archived
 * independently).
 *
 * Since migration v37 a row is an *experiment*, not just a setup: `kind`
 * says what is being varied and hypothesis/prediction/verdict record the
 * scientific frame around it.
 */
export const experimentVersions = sqliteTable(
	"experiment_versions",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		experimentId: integer("experiment_id")
			.notNull()
			.references(() => experiments.id, { onDelete: "cascade" }),
		version: integer("version").notNull(),
		label: text("label").notNull(),
		setupPath: text("setup_path"),
		parentVersionId: integer("parent_version_id"),
		appliedChanges: text("applied_changes"), // JSON: AppliedChange[]
		driverComment: text("driver_comment"),
		// Engineer/AI free-text annotation on this node — distinct from the
		// driver's subjective feel comment. The setup-engineer agent writes here
		// to persist per-version reasoning that must survive chat compaction
		// (migration v31).
		notes: text("notes"),
		engine: text("engine"),
		// F1's captured base / target F1CarSetup JSON (migration v30). Null for
		// file-based ACC/AC-Evo nodes, which keep using setupPath.
		setupSnapshot: text("setup_snapshot"),
		/** Exact setup file bytes when this version was created. Null when the file was already gone. */
		setupContent: blob("setup_content", { mode: "buffer" }),
		setupSha256: text("setup_sha256"),
		// What this node changes (migration v37). 'setup' = a setup file under
		// evaluation (the original and default meaning); 'drill' = a driving
		// change under evaluation, which has no setupPath/setupSnapshot at all.
		kind: text("kind").notNull().default("setup"), // 'setup' | 'drill'
		// The experiment frame around the change. `hypothesis` is why we expect
		// this to help, `prediction` is the falsifiable claim it makes.
		hypothesis: text("hypothesis"),
		prediction: text("prediction"),
		// Outcome once laps have been run against it. Always a human call — no
		// code path infers a verdict from lap data. `lap_metrics` observations are
		// test-agnostic by design; the chat agent may propose a verdict from them,
		// but the driver records it. `verdictSource` is how the driver decided.
		verdict: text("verdict"), // 'better' | 'worse' | 'neutral' | 'inconclusive'
		verdictAt: text("verdict_at"),
		verdictSource: text("verdict_source"), // 'manual' | 'ai' (suggested in chat, accepted by driver)
		status: text("status").notNull().default("active"), // 'active' | 'archived' | 'deleted'
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => ({
		sessionIdx: index("idx_experiment_versions_experiment").on(table.experimentId),
		// A version number identifies an arm in tool calls ("branch from v5"), in
		// the version tree and in the undo log. Two arms sharing one is not a
		// display bug, it is three subsystems disagreeing. Enforced since v41.
		experimentVersionUnique: unique("idx_experiment_versions_experiment_version").on(
			table.experimentId,
			table.version,
		),
	}),
);

/**
 * Tuning actions — append-only action log backing session-scoped undo
 * (migration v30; see docs/architecture/setup-engineer.md). Every mutating
 * op (apply/branch/add-base/import/set-head/delete/restore/rename/exclude)
 * records its inverse here. `inversePayload` holds only small JSON refs (created
 * versionId, prior head, prior lap stamps) — no blobs — so full-session depth is
 * cheap. `experimentId` is a soft ref (no FK; SQLite can't ALTER-ADD one,
 * matching the laps.experiment_id precedent).
 */
export const experimentActions = sqliteTable(
	"experiment_actions",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		experimentId: integer("experiment_id").notNull(),
		kind: text("kind").notNull(),
		inversePayload: text("inverse_payload"), // JSON
		undone: integer("undone", { mode: "boolean" }).notNull().default(false),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => ({
		sessionIdx: index("idx_experiment_actions_experiment").on(table.experimentId),
	}),
);

/** One period of collecting laps for an experiment. At most one row is not `ended`. */
export const experimentRuns = sqliteTable(
	"experiment_runs",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		experimentId: integer("experiment_id")
			.notNull()
			.references(() => experiments.id, { onDelete: "cascade" }),
		versionId: integer("version_id").references(() => experimentVersions.id, { onDelete: "set null" }),
		state: text("state").$type<RunState>().notNull(),
		pauseReason: text("pause_reason").$type<RunPauseReason>(),
		endReason: text("end_reason").$type<RunEndReason>(),
		targetLaps: integer("target_laps").notNull(),
		outing: integer("outing").notNull().default(1),
		revision: integer("revision").notNull().default(1),
		setupConfirmedAt: text("setup_confirmed_at"),
		allowUnknownSession: integer("allow_unknown_session", { mode: "boolean" }).notNull().default(false),
		lastLapId: integer("last_lap_id"),
		lastLapReason: text("last_lap_reason").$type<LapRejectReason>(),
		verdict: text("verdict").$type<RunVerdict>(),
		verdictDeltaSec: real("verdict_delta_sec"),
		startedAt: text("started_at").notNull(),
		endedAt: text("ended_at"),
	},
	(table) => ({
		experimentIdx: index("idx_experiment_runs_experiment").on(table.experimentId),
		openIdx: uniqueIndex("idx_experiment_runs_open").on(sql`(state <> 'ended')`).where(sql`state <> 'ended'`),
	}),
);

/**
 * Cached AI comparison analyses keyed on a lap pair.
 * lapAId/lapBId are stored in canonical order (min, max).
 * `kind` discriminates the analysis type — currently only "inputs" but kept
 * generic so additional comparison analyses can share the table.
 */
export const compareAnalyses = sqliteTable(
	"compare_analyses",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		lapAId: integer("lap_a_id").notNull(),
		lapBId: integer("lap_b_id").notNull(),
		kind: text("kind").notNull().default("inputs"),
		analysis: text("analysis").notNull(),
		inputTokens: integer("input_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		costUsd: real("cost_usd").notNull().default(0),
		durationMs: integer("duration_ms").notNull().default(0),
		model: text("model").notNull().default(""),
		staleReason: text("stale_reason"),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => [unique().on(table.lapAId, table.lapBId, table.kind)],
);

/**
 * Per-lap derived metrics (static insights + per-segment input stats), cached so
 * consumers don't re-decode or re-analyse a lap on every read.
 *
 * `algo_version` versions segment stats. `insight_version` independently
 * versions deterministic static analysis. Stale rows are overwritten in place
 * on read or through the explicit backfill/rerun endpoint.
 */
export const lapMetrics = sqliteTable("lap_metrics", {
	lapId: integer("lap_id")
		.primaryKey()
		.references(() => laps.id, { onDelete: "cascade" }),
	algoVersion: integer("algo_version").notNull().default(1),
	insightVersion: integer("insight_version").notNull().default(0),
	insights: text("insights").notNull(),
	unavailableDetectors: text("unavailable_detectors"),
	segmentStats: text("segment_stats").notNull(),
	computedAt: text("computed_at").notNull().default(sql`(datetime('now'))`),
});

/**
 * Cached Driver Profile summary snapshots, one row per profile scope.
 *
 * `scopeKey` (JSON tuple of gameId, carId and trackId, with null for unset IDs)
 * carries the uniqueness rather than a composite index over the three columns,
 * because SQLite's UNIQUE constraint treats NULLs as distinct.
 *
 * `poolKey` is a digest of the newest candidate lap ids the summary was built
 * from. It is the staleness check: driving another lap in scope changes the
 * digest without decoding telemetry.
 *
 * `fingerprint` is the deterministic aggregator output, stored beside the
 * model's DriverProfileSummary `plan` snapshot for auditing.
 */
export const driverProfiles = sqliteTable(
	"driver_profiles",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		scopeKey: text("scope_key").notNull(),
		gameId: text("game_id").notNull(),
		carId: text("car_id"),
		trackId: text("track_id"),
		poolKey: text("pool_key").notNull(),
		/** JSON — DriverFingerprint from packages/backend-core/driver-profile/fingerprint.ts. */
		fingerprint: text("fingerprint").notNull(),
		/** JSON — DriverProfileSummary snapshot from the Driver Profiler agent. */
		plan: text("plan").notNull(),
		inputTokens: integer("input_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		costUsd: real("cost_usd").notNull().default(0),
		durationMs: integer("duration_ms").notNull().default(0),
		model: text("model").notNull().default(""),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
	},
	(table) => [unique().on(table.scopeKey)],
);

/** Immutable ledger of manual and background driver-profile attempts. */
export const driverProfileRuns = sqliteTable(
	"driver_profile_runs",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		scopeKey: text("scope_key").notNull(),
		gameId: text("game_id").notNull(),
		carId: text("car_id"),
		trackId: text("track_id"),
		poolKey: text("pool_key").notNull(),
		status: text("status", { enum: ["queued", "running", "succeeded", "failed"] }).notNull().default("queued"),
		/** JSON — deterministic DriverFingerprint snapshot, when available. */
		fingerprint: text("fingerprint"),
		/** JSON — generated DriverProfileSummary snapshot, when available. */
		plan: text("plan"),
		error: text("error"),
		inputTokens: integer("input_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		costUsd: real("cost_usd").notNull().default(0),
		durationMs: integer("duration_ms").notNull().default(0),
		model: text("model").notNull().default(""),
		createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
		startedAt: text("started_at"),
		completedAt: text("completed_at"),
	},
	(table) => [
		index("driver_profile_runs_scope_status_idx").on(table.scopeKey, table.status),
		index("driver_profile_runs_scope_created_idx").on(table.scopeKey, table.createdAt, table.id),
	],
);
/** Trigger-owned source revisions; publication state is independent of source rows. */
export const dashboardSummaryState = sqliteTable("dashboard_summary_state", {
	sessionId: integer("session_id").primaryKey(),
	sourceRevision: integer("source_revision").notNull().default(1),
	publishedRevision: integer("published_revision").notNull().default(0),
	processorVersion: integer("processor_version").notNull().default(0),
	metadataDirty: integer("metadata_dirty").notNull().default(1),
	captureDirty: integer("capture_dirty").notNull().default(1),
	captureReady: integer("capture_ready").notNull().default(1),
	deleted: integer("deleted").notNull().default(0),
	retryCount: integer("retry_count").notNull().default(0),
	nextRetryAt: text("next_retry_at"),
	lastSuccessAt: text("last_success_at"),
	lastErrorCode: text("last_error_code"),
	updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
}, (table) => [index("dashboard_state_work_idx").on(table.metadataDirty, table.sourceRevision, table.sessionId), index("dashboard_state_retry_idx").on(table.nextRetryAt, table.sessionId)]);

/** One exact, replaceable publication per source session. */
export const dashboardSessionSummaries = sqliteTable("dashboard_session_summaries", {
	sessionId: integer("session_id").primaryKey(),
	sourceRevision: integer("source_revision").notNull(),
	processorVersion: integer("processor_version").notNull(),
	gameId: text("game_id").notNull(),
	createdAtMs: integer("created_at_ms").notNull(),
	carKey: text("car_key"),
	trackKey: text("track_key"),
	carId: text("car_id"),
	trackId: text("track_id"),
	sessionType: text("session_type"),
	lapCount: integer("lap_count").notNull(),
	positiveLaps: integer("positive_laps").notNull(),
	validLaps: integer("valid_laps").notNull(),
	paceLaps: integer("pace_laps").notNull().default(0),
	drivenSeconds: real("driven_seconds").notNull(),
	validSeconds: real("valid_seconds").notNull(),
	paceSeconds: real("pace_seconds").notNull().default(0),
	validMeanSeconds: real("valid_mean_seconds"),
	validM2Seconds: real("valid_m2_seconds"),
	bestLapSeconds: real("best_lap_seconds"),
	firstLapAtMs: integer("first_lap_at_ms"),
	lastLapAtMs: integer("last_lap_at_ms"),
	favouriteLaps: integer("favourite_laps").notNull().default(0),
	favouriteSeconds: real("favourite_seconds").notNull().default(0),
	distanceLaps: integer("distance_laps").notNull().default(0),
	distanceMeters: real("distance_meters"),
	trackLengthMeters: real("track_length_meters"),
	elapsedSeconds: real("elapsed_seconds"),
	durationAttribution: text("duration_attribution_json", { mode: "json" }).$type<DashboardDurationAttribution>(),
	durationStatus: text("duration_status").notNull().default("pending"),
	podiumStatus: text("podium_status").notNull().default("unavailable"),
	sectorLayoutKey: text("sector_layout_key"),
	sectorCount: integer("sector_count"),
	sourceSectorStartsJson: text("source_sector_starts_json"),
	sectorStatus: text("sector_status").notNull().default("pending"),
	podiumPosition: integer("podium_position").notNull().default(0),
	captureRevision: text("capture_revision"),
	weatherRevision: text("weather_revision"),
	weatherStatus: text("weather_status").notNull().default("pending"),
	weatherConditionsJson: text("weather_conditions_json"),
	evidenceVersion: integer("evidence_version").notNull().default(0),
}, (table) => [
	index("dashboard_summary_game_time_idx").on(table.gameId, table.createdAtMs, table.sessionId),
	index("dashboard_summary_time_idx").on(table.createdAtMs, table.sessionId),
]);

/** Derived dashboard session identity and indexed UTC timestamp; never mutates source sessions. */
export const dashboardSessionIndex = sqliteTable("dashboard_session_index", {
	sessionId: integer("session_id").primaryKey(),
	createdAtMs: integer("created_at_ms").notNull(),
	gameId: text("game_id").notNull(),
	ownership: text("ownership").notNull(),
	carId: text("car_id"),
	sessionType: text("session_type"),
}, (table) => [
	index("dashboard_session_time_idx").on(table.createdAtMs, table.sessionId),
	index("dashboard_session_game_time_idx").on(table.gameId, table.createdAtMs, table.sessionId),
]);

export const dashboardSessionDays = sqliteTable("dashboard_session_days", {
	sessionId: integer("session_id").notNull(),
	utcDay: text("utc_day").notNull(),
	gameId: text("game_id").notNull(),
	carKey: text("car_key").notNull().default(""),
	trackKey: text("track_key").notNull().default(""),
	lapCount: integer("lap_count").notNull(),
	positiveLaps: integer("positive_laps").notNull(),
	validLaps: integer("valid_laps").notNull(),
	paceLaps: integer("pace_laps").notNull().default(0),
	drivenSeconds: real("driven_seconds").notNull(),
	validSeconds: real("valid_seconds").notNull(),
	paceSeconds: real("pace_seconds").notNull().default(0),
	bestLapSeconds: real("best_lap_seconds"),
	meanLapSeconds: real("mean_lap_seconds"),
	m2LapSeconds: real("m2_lap_seconds"),
	favouriteLaps: integer("favourite_laps").notNull().default(0),
	favouriteSeconds: real("favourite_seconds").notNull().default(0),
	distanceLaps: integer("distance_laps").notNull().default(0),
	distanceMeters: real("distance_meters"),
	podiumFirst: integer("podium_first").notNull().default(0),
	podiumSecond: integer("podium_second").notNull().default(0),
	podiumThird: integer("podium_third").notNull().default(0),
}, (table) => [
	primaryKey({ columns: [table.sessionId, table.utcDay, table.gameId, table.carKey, table.trackKey] }),
	index("dashboard_days_game_day_idx").on(table.gameId, table.utcDay, table.sessionId),
	index("dashboard_days_track_idx").on(table.gameId, table.trackKey, table.utcDay),
	index("dashboard_days_car_idx").on(table.gameId, table.carKey, table.utcDay),
]);

export const dashboardSessionSectors = sqliteTable("dashboard_session_sectors", {
	sessionId: integer("session_id").notNull(),
	layoutKey: text("layout_key").notNull(),
	sectorIndex: integer("sector_index").notNull(),
	bestSeconds: real("best_seconds").notNull(),
}, (table) => [primaryKey({ columns: [table.sessionId, table.layoutKey, table.sectorIndex] })]);

export const dashboardSessionTimeBuckets = sqliteTable("dashboard_session_time_buckets", {
	sessionId: integer("session_id").notNull(),
	bucketStartMs: integer("bucket_start_ms").notNull(),
	gameId: text("game_id").notNull(),
	validLaps: integer("valid_laps").notNull(),
	positiveLaps: integer("positive_laps").notNull(),
	paceLaps: integer("pace_laps").notNull().default(0),
	drivenSeconds: real("driven_seconds").notNull(),
	validSeconds: real("valid_seconds").notNull().default(0),
	podiumFirst: integer("podium_first").notNull().default(0),
	paceSeconds: real("pace_seconds").notNull().default(0),
	podiumSecond: integer("podium_second").notNull().default(0),
	podiumThird: integer("podium_third").notNull().default(0),
}, (table) => [primaryKey({ columns: [table.sessionId, table.bucketStartMs, table.gameId] })]);
export const dashboardDayEntities = sqliteTable("dashboard_day_entities", {
	utcDay: text("utc_day").notNull(),
	gameId: text("game_id").notNull(),
	carKey: text("car_key").notNull(),
	trackKey: text("track_key").notNull(),
	lapCount: integer("lap_count").notNull(),
	positiveLaps: integer("positive_laps").notNull(),
	validLaps: integer("valid_laps").notNull(),
	drivenSeconds: real("driven_seconds").notNull(),
	paceLaps: integer("pace_laps").notNull().default(0),
	validSeconds: real("valid_seconds").notNull(),
	validMeanSeconds: real("valid_mean_seconds"),
	validM2Seconds: real("valid_m2_seconds"),
	paceSeconds: real("pace_seconds").notNull().default(0),
	favouriteLaps: integer("favourite_laps").notNull(),
	favouriteSeconds: real("favourite_seconds").notNull(),
	distanceLaps: integer("distance_laps").notNull(),
	distanceMeters: real("distance_meters").notNull(),
	podiumFirst: integer("podium_first").notNull(),
	podiumSecond: integer("podium_second").notNull(),
	podiumThird: integer("podium_third").notNull(),
}, (table) => [
	primaryKey({ columns: [table.utcDay, table.gameId, table.carKey, table.trackKey] }),
	index("dashboard_day_entities_scope_idx").on(table.gameId, table.utcDay),
	index("dashboard_day_entities_track_idx").on(table.gameId, table.trackKey, table.utcDay),
	index("dashboard_day_entities_car_idx").on(table.gameId, table.carKey, table.utcDay),
]);
export const dashboardMonthEntities = sqliteTable("dashboard_month_entities", {
	utcMonth: text("utc_month").notNull(),
	gameId: text("game_id").notNull(),
	carKey: text("car_key").notNull(),
	trackKey: text("track_key").notNull(),
	lapCount: integer("lap_count").notNull(),
	positiveLaps: integer("positive_laps").notNull(),
	validLaps: integer("valid_laps").notNull(),
	drivenSeconds: real("driven_seconds").notNull(),
	paceLaps: integer("pace_laps").notNull().default(0),
	validSeconds: real("valid_seconds").notNull(),
	validMeanSeconds: real("valid_mean_seconds"),
	validM2Seconds: real("valid_m2_seconds"),
	paceSeconds: real("pace_seconds").notNull().default(0),
	favouriteLaps: integer("favourite_laps").notNull(),
	favouriteSeconds: real("favourite_seconds").notNull(),
	distanceLaps: integer("distance_laps").notNull(),
	distanceMeters: real("distance_meters").notNull(),
	podiumFirst: integer("podium_first").notNull(),
	podiumSecond: integer("podium_second").notNull(),
	podiumThird: integer("podium_third").notNull(),
}, (table) => [
	primaryKey({ columns: [table.utcMonth, table.gameId, table.carKey, table.trackKey] }),
	index("dashboard_month_entities_scope_idx").on(table.gameId, table.utcMonth),
	index("dashboard_month_entities_track_idx").on(table.gameId, table.trackKey, table.utcMonth),
	index("dashboard_month_entities_car_idx").on(table.gameId, table.carKey, table.utcMonth),
]);

export const dashboardTimeBuckets = sqliteTable("dashboard_time_buckets", {
	bucketStartMs: integer("bucket_start_ms").notNull(),
	gameId: text("game_id").notNull(),
	validLaps: integer("valid_laps").notNull(),
	positiveLaps: integer("positive_laps").notNull(),
	drivenSeconds: real("driven_seconds").notNull(),
	paceLaps: integer("pace_laps").notNull().default(0),
	validSeconds: real("valid_seconds").notNull(),
	podiumFirst: integer("podium_first").notNull(),
	podiumSecond: integer("podium_second").notNull(),
	paceSeconds: real("pace_seconds").notNull().default(0),
	podiumThird: integer("podium_third").notNull(),
}, (table) => [
	primaryKey({ columns: [table.bucketStartMs, table.gameId] }),
	index("dashboard_time_buckets_game_time_idx").on(table.gameId, table.bucketStartMs),
]);

export const dashboardBackfillCursor = sqliteTable("dashboard_backfill_cursor", {
	id: integer("id").primaryKey(),
	lastSessionId: integer("last_session_id").notNull().default(0),
	updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});

export const dashboardLapIndex = sqliteTable("dashboard_lap_index", {
	lapId: integer("lap_id").primaryKey(),
	sessionId: integer("session_id").notNull(),
	createdAtMs: integer("created_at_ms").notNull(),
	lapTime: real("lap_time").notNull(),
	isValid: integer("is_valid").notNull(),
	invalidReason: text("invalid_reason"),
	classification: text("classification"),
	sectorTimes: text("sector_times"),
}, (table) => [
	index("dashboard_lap_session_time_idx").on(table.sessionId, table.lapTime, table.lapId),
	index("dashboard_lap_session_created_idx").on(table.sessionId, table.createdAtMs, table.lapId),
	index("dashboard_lap_created_idx").on(table.createdAtMs, table.sessionId, table.lapId),
]);
export const strategyStints = sqliteTable("strategy_stints", {
	id: text("id").primaryKey(),
	sessionId: integer("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	driverKey: text("driver_key").notNull(),
	ordinal: integer("ordinal").notNull(),
	status: text("status", { enum: ["active", "completed", "interrupted"] }).notNull(),
	payload: text("payload").notNull(),
	totals: text("totals").notNull().default("{}"),
	revision: integer("revision").notNull().default(1),
}, (table) => [uniqueIndex("strategy_stints_session_driver_ordinal_idx").on(table.sessionId, table.driverKey, table.ordinal)]);

export const strategyLapMetrics = sqliteTable("strategy_lap_metrics", {
	sessionId: integer("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	driverKey: text("driver_key").notNull(),
	lapId: integer("lap_id").notNull().references(() => laps.id, { onDelete: "cascade" }),
	algorithmVersion: text("algorithm_version").notNull(),
	stintId: text("stint_id").notNull().references(() => strategyStints.id, { onDelete: "cascade" }),
	payload: text("payload").notNull(),
}, (table) => [primaryKey({ columns: [table.sessionId, table.driverKey, table.lapId, table.algorithmVersion] })]);

export const pitEstimates = sqliteTable("pit_estimates", {
	id: text("id").primaryKey(),
	sessionId: integer("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	driverKey: text("driver_key").notNull(),
	stintId: text("stint_id").notNull(),
	epochOrdinal: integer("epoch_ordinal").notNull(),
	sequence: integer("sequence").notNull(),
	payload: text("payload").notNull(),
}, (table) => [uniqueIndex("pit_estimates_source_idx").on(table.sessionId, table.driverKey, table.epochOrdinal, table.sequence)]);

export const strategyDriverState = sqliteTable("strategy_driver_state", {
	sessionId: integer("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	driverKey: text("driver_key").notNull(),
	nextEpochOrdinal: integer("next_epoch_ordinal").notNull().default(0),
	highWaterEpoch: integer("high_water_epoch").notNull().default(0),
	highWaterSequence: integer("high_water_sequence").notNull().default(0),
	clearEpoch: integer("clear_epoch").notNull().default(0),
	clearSequence: integer("clear_sequence").notNull().default(-1),
	clearGeneration: integer("clear_generation").notNull().default(0),
}, (table) => [primaryKey({ columns: [table.sessionId, table.driverKey] })]);

export const strategyHistoryRevisions = sqliteTable("strategy_history_revisions", {
	gameId: text("game_id").notNull(),
	driverKey: text("driver_key").notNull(),
	revision: integer("revision").notNull().default(0),
}, (table) => [primaryKey({ columns: [table.gameId, table.driverKey] })]);

export const strategySourceEpochs = sqliteTable("strategy_source_epochs", {
	sessionId: integer("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	sourceEpoch: text("source_epoch").notNull(),
	epochOrdinal: integer("epoch_ordinal").notNull(),
}, (table) => [
	primaryKey({ columns: [table.sessionId, table.sourceEpoch] }),
	uniqueIndex("strategy_source_epochs_ordinal_idx").on(table.sessionId, table.epochOrdinal),
]);

export const strategySessionState = sqliteTable("strategy_session_state", {
	sessionId: integer("session_id").primaryKey().references(() => sessions.id, { onDelete: "cascade" }),
	highWaterEpoch: integer("high_water_epoch").notNull().default(0),
	highWaterSequence: integer("high_water_sequence").notNull().default(-1),
	rebuildGeneration: text("rebuild_generation"),
	backfillFailedVersion: text("backfill_failed_version"),
});

export const strategySourceAdmissions = sqliteTable("strategy_source_admissions", {
	sessionId: integer("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	sourceKey: text("source_key").notNull(),
	epochOrdinal: integer("epoch_ordinal").notNull(),
	sequence: integer("sequence").notNull(),
}, (table) => [
	primaryKey({ columns: [table.sessionId, table.sourceKey] }),
	uniqueIndex("strategy_source_admissions_order_idx").on(table.sessionId, table.epochOrdinal, table.sequence),
]);

export const racePlans = sqliteTable("race_plans", {
	id: text("id").primaryKey(),
	gameId: text("game_id").notNull(),
	carId: text("car_id").notNull(),
	trackId: text("track_id").notNull(),
	pi: real("pi"),
	createdAt: text("created_at").notNull(),
	updatedAt: text("updated_at").notNull(),
	payload: text("payload").notNull(),
	derivedFrom: text("derived_from"),
}, (table) => [
	index("race_plans_game_updated_idx").on(table.gameId, table.updatedAt, table.id),
	index("race_plans_identity_idx").on(table.gameId, table.carId, table.trackId, table.pi),
]);

export const activeRacePlans = sqliteTable("active_race_plans", {
	gameId: text("game_id").notNull(),
	carId: text("car_id").notNull(),
	trackId: text("track_id").notNull(),
	planId: text("plan_id").notNull().references(() => racePlans.id, { onDelete: "cascade" }),
}, (table) => [primaryKey({ columns: [table.gameId, table.carId, table.trackId] })]);

export const sessionRacePlans = sqliteTable("session_race_plans", {
	sessionId: integer("session_id").primaryKey().references(() => sessions.id, { onDelete: "cascade" }),
	planId: text("plan_id").notNull(),
	driverKey: text("driver_key").notNull(),
	capturedAt: text("captured_at").notNull(),
	payload: text("payload").notNull(),
}, (table) => [index("session_race_plans_plan_idx").on(table.planId)]);

export const classificationMigrationRecordings = sqliteTable("classification_migration_recordings", {
	recordingId: text("recording_id").primaryKey(),
	sourceKey: text("source_key").notNull(),
	version: integer("version").notNull(),
	sourceRevision: integer("source_revision").notNull().default(1),
	resultRevision: integer("result_revision").notNull().default(0),
	attempt: integer("attempt").notNull().default(0),
	state: text("state").notNull(),
	sourceSignature: text("source_signature"),
	reason: text("reason"),
}, (table) => [
	unique().on(table.sourceKey),
]);

export const classificationMigrationMeta = sqliteTable("classification_migration_meta", {
	id: integer("id").primaryKey(),
	version: integer("version").notNull(),
	revision: integer("revision").notNull().default(0),
	cutoffSessionId: integer("cutoff_session_id").notNull().default(0),
});

/** A finished AC EVO free-roam Time Attack run: the lap it was saved as, plus its route and splits. */
export const timeAttackRuns = sqliteTable("time_attack_runs", {
	lapId: integer("lap_id").primaryKey().references(() => laps.id, { onDelete: "cascade" }),
	map: text("map").notNull(),
	routeId: text("route_id").notNull(),
	splitsMs: text("splits_ms").notNull(), // JSON (number | null)[]
}, (table) => [
	index("time_attack_runs_route").on(table.map, table.routeId),
]);

export const lapConditions = sqliteTable("lap_conditions", {
	lapId: integer("lap_id").primaryKey().references(() => laps.id, { onDelete: "cascade" }),
	sessionId: integer("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	gameId: text("game_id").notNull(),
	carId: text("car_id").notNull(),
	trackId: text("track_id").notNull(),
	pi: real("pi"),
	lapSeconds: real("lap_seconds").notNull(),
	valid: integer("valid", { mode: "boolean" }).notNull().default(true),
	classification: text("classification").$type<LapClassification | null>(),
	compounds: text("compounds"),
	wetness: text("wetness"),
	fuelStart: real("fuel_start"),
	fuelEnd: real("fuel_end"),
	fuelUnit: text("fuel_unit"),
	wearStart: text("wear_start"),
	wearEnd: text("wear_end"),
	recordedAt: text("recorded_at").notNull(),
	status: text("status", { enum: ["ok", "unavailable"] }).notNull().default("ok"),
	derivationVersion: text("derivation_version").notNull(),
	damaged: integer("damaged", { mode: "boolean" }).notNull().default(false),
}, (table) => [
	index("lap_conditions_identity_wetness_idx").on(table.gameId, table.carId, table.trackId, table.wetness),
]);

export const pitStopMeasurements = sqliteTable("pit_stop_measurements", {
	sessionId: integer("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	lap: integer("lap").notNull(),
	gameId: text("game_id").notNull(),
	carId: text("car_id").notNull(),
	trackId: text("track_id").notNull(),
	pi: real("pi"),
	referenceLapSeconds: real("reference_lap_seconds").notNull(),
	referenceSource: text("reference_source").notNull(),
	inLapSeconds: real("in_lap_seconds").notNull(),
	outLapSeconds: real("out_lap_seconds").notNull(),
	inLapLossSeconds: real("in_lap_loss_seconds").notNull(),
	outLapLossSeconds: real("out_lap_loss_seconds").notNull(),
	stationarySeconds: real("stationary_seconds").notNull(),
	stationaryIn: text("stationary_in").notNull(),
	totalLossSeconds: real("total_loss_seconds").notNull(),
	fuelAdded: real("fuel_added"),
	tyresChanged: text("tyres_changed"),
	energyAdded: real("energy_added"),
	recordedAt: text("recorded_at").notNull(),
}, (table) => [
	primaryKey({ columns: [table.sessionId, table.lap] }),
	index("pit_stop_measurements_identity_idx").on(table.gameId, table.carId, table.trackId),
]);

export const racePlanExecutions = sqliteTable("race_plan_executions", {
	sessionId: integer("session_id").primaryKey().references(() => sessions.id, { onDelete: "cascade" }),
	planId: text("plan_id").notNull(),
	originalPlanId: text("original_plan_id").notNull(),
	planUpdatedAt: text("plan_updated_at").notNull(),
	executionRevision: integer("execution_revision").notNull().default(1),
	state: text("state").notNull(),
	updatedAt: text("updated_at").notNull(),
}, (table) => [index("race_plan_executions_plan_idx").on(table.planId)]);

/** Disposable: a missing or outdated row only means the lap is loaded whole. */
export const lapSliceIndexes = sqliteTable("lap_slice_indexes", {
	lapId: integer("lap_id").primaryKey().references(() => laps.id, { onDelete: "cascade" }),
	fileIdentity: text("file_identity").notNull(),
	formatVersion: integer("format_version").notNull(),
	parserVersion: text("parser_version").notNull(),
	frameWindow: text("frame_window").notNull(),
	/** Null when the lap cannot be indexed; `failure` says why. */
	payload: blob("payload", { mode: "buffer" }),
	failure: text("failure"),
});

/** The last storage pass of a session and the recording it read, so an unchanged session is not read again. */
export const recordingPasses = sqliteTable("recording_passes", {
	sessionId: integer("session_id").primaryKey().references(() => sessions.id, { onDelete: "cascade" }),
	version: text("version").notNull(),
	sourceSignature: text("source_signature").notNull(),
	outcome: text("outcome", { enum: ["compact", "kept", "failed", "missing"] }).notNull(),
	message: text("message"),
	finishedAt: text("finished_at").notNull(),
});

export const pitLaneEntries = sqliteTable("pit_lane_entries", {
	sessionId: integer("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	lap: integer("lap").notNull(),
	gameId: text("game_id").notNull(),
	carId: text("car_id").notNull(),
	trackId: text("track_id").notNull(),
	pi: real("pi"),
	kind: text("kind").notNull(),
	stationarySeconds: real("stationary_seconds").notNull().default(0),
	lossSeconds: real("loss_seconds"),
	stopOrdinal: integer("stop_ordinal"),
	penaltySeconds: real("penalty_seconds"),
	recordedAt: text("recorded_at").notNull(),
}, (table) => [
	primaryKey({ columns: [table.sessionId, table.lap] }),
	index("pit_lane_entries_identity_idx").on(table.gameId, table.carId, table.trackId),
]);

export const raceStrategyStates = sqliteTable("race_strategy_states", {
	sessionId: integer("session_id").primaryKey().references(() => sessions.id, { onDelete: "cascade" }),
	revision: integer("revision").notNull().default(0),
	lap: integer("lap").notNull().default(0),
	state: text("state").notNull().default("{}"),
	updatedAt: text("updated_at").notNull(),
});

export const events = sqliteTable("events", {
	id: integer("id").primaryKey({ autoIncrement: true }),
	source: text("source").notNull(),
	type: text("type").notNull(),
	sessionId: integer("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
	lap: integer("lap"),
	dedupeKey: text("dedupe_key").notNull(),
	payload: text("payload").notNull(),
	createdAt: text("created_at").notNull(),
}, (table) => [
	uniqueIndex("events_dedupe_idx").on(table.sessionId, table.source, table.dedupeKey),
	index("events_session_source_idx").on(table.sessionId, table.source, table.id),
]);

export const paintDesigns = sqliteTable("paint_designs", {
	id: text("id").primaryKey(),
	carId: text("car_id").notNull(),
	name: text("name").notNull(),
	revision: integer("revision").notNull(),
	document: text("document").notNull(),
	undo: text("undo").notNull(),
	updatedAt: text("updated_at").notNull(),
}, (table) => [index("paint_designs_car_updated_idx").on(table.carId, table.updatedAt)]);

export const paintPreviews = sqliteTable("paint_previews", {
	designId: text("design_id").primaryKey(),
	revision: integer("revision").notNull(),
	mediaType: text("media_type").notNull(),
	bytes: blob("bytes", { mode: "buffer" }).notNull(),
});

export const paintAssets = sqliteTable("paint_assets", {
	id: text("id").primaryKey(),
	mediaType: text("media_type").notNull(),
	width: integer("width").notNull(),
	height: integer("height").notNull(),
	bytes: blob("bytes", { mode: "buffer" }).notNull(),
	createdAt: text("created_at").notNull(),
});
