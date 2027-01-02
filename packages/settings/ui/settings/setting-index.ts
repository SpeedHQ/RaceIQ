import { m } from "@raceiq/client-platform/messages";
import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { SCREEN_STANDINGS_GAMES } from "@raceiq/shared/telemetry/live/screen-standings";
import { PROVIDER_KEY_LABELS } from "./ai-state";
import type { SectionId } from "./navigation";

interface SettingIndexEntry {
  id: string;
  section: SectionId;
  label: () => string;
  help?: () => string;
  available?: "desktop" | "windows" | "liveEngineer" | "gt7" | "raceRoom" | "racePlanner";
  /** The row to go to while this one is not shown, because it depends on another choice or on the state of the server. */
  within?: string;
}

const inGroup = (group: () => string, label: () => string) => () => `${group()}: ${label()}`;

/** The rows of one AI feature. Every feature repeats "Model" and the like, so the feature name comes first. */
function aiFeature(id: string, title: () => string, help: () => string, options: Record<string, () => string>): SettingIndexEntry[] {
  const provider = `${id}-provider`;
  return [
    { id: provider, section: "ai", label: title, help },
    ...Object.entries({ model: m.ai_model_label, ...options }).map(([key, label]): SettingIndexEntry => ({ id: `${id}-${key}`, section: "ai", label: inGroup(title, label), within: provider })),
  ];
}

export const SETTING_INDEX: readonly SettingIndexEntry[] = [
  { id: "language", section: "general", label: m.label_language, help: m.settings_language_desc },
  { id: "launch-on-login", section: "general", label: m.label_launch_on_login, help: m.settings_launch_on_login_desc },
  { id: "keep-running-when-closed", section: "general", label: m.settings_keep_running_when_closed, help: m.settings_keep_running_when_closed_desc, available: "desktop" },

  ...KNOWN_GAME_IDS.map((game): SettingIndexEntry => ({
    id: `game-${game}`, section: "games", label: () => tryGetGame(game)?.displayName ?? game, help: m.games_desc, available: game === "gt7" ? "gt7" : game === "raceroom" ? "raceRoom" : undefined,
  })),
  ...SCREEN_STANDINGS_GAMES.map((game): SettingIndexEntry => ({
    id: `screen-standings-${game}`, section: "games", label: inGroup(() => tryGetGame(game)?.displayName ?? game, m.settings_standings_label), help: m.settings_standings_desc, within: `game-${game}`,
  })),
  { id: "iracing-capture", section: "games", label: m.settings_iracing_title, help: m.settings_iracing_description, within: "game-iracing" },
  { id: "tire-compound", section: "games", label: m.threshold_compound_label },
  { id: "tire-custom-compound", section: "games", label: m.threshold_custom_compound_label },
  { id: "tire-cliff", section: "games", label: m.threshold_cliff_label },
  { id: "tire-dead", section: "games", label: m.threshold_dead_label },
  { id: "auto-race-plan", section: "games", label: m.auto_race_plan_label, help: m.auto_race_plan_desc, available: "racePlanner" },
  { id: "pitLaneLossSeconds", section: "games", label: m.pit_fallback_lane_loss, help: m.pit_fallback_desc },
  { id: "pitServiceBaseSeconds", section: "games", label: m.pit_fallback_service_base, help: m.pit_fallback_desc },
  { id: "pitFuelSecondsPerUnit", section: "games", label: m.pit_fallback_fuel_unit, help: m.pit_fallback_desc },
  { id: "pitTyreChangeSeconds", section: "games", label: m.pit_fallback_tyre_change, help: m.pit_fallback_desc },
  { id: "pitEnergySecondsPerFraction", section: "games", label: m.pit_fallback_energy_fraction, help: m.pit_fallback_desc },
  { id: "pitRepairSeconds", section: "games", label: m.pit_fallback_repair_seconds, help: m.pit_fallback_desc },

  { id: "online-account", section: "online", label: m.online_account_title, help: m.online_signed_out_help },
  { id: "online-sharing", section: "online", label: m.online_share_title, help: m.online_share_help, within: "online-account" },
  { id: "online-setup-sharing", section: "online", label: m.online_setup_share_title, help: m.online_setup_share_help, within: "online-account" },
  { id: "online-name", section: "online", label: m.online_name_title, help: m.online_name_help, within: "online-account" },
  { id: "online-identity", section: "online", label: m.online_identity_title, help: m.online_identity_description },

  { id: "udp-port", section: "connection", label: m.label_udp_port, help: m.settings_connection_desc },
  { id: "ws-refresh-rate", section: "connection", label: m.settings_live_refresh_rate, help: m.settings_live_refresh_rate_desc },
  { id: "render-fps-cap", section: "connection", label: m.settings_render_frame_cap, help: m.settings_render_frame_cap_desc },
  { id: "forza-guide", section: "connection", label: m.settings_forza_guide_toggle },
  { id: "f1-guide", section: "connection", label: m.settings_f1_guide_toggle },

  { id: "password-protection", section: "access", label: m.access_protection },
  { id: "access-current-password", section: "access", label: m.access_current_password, within: "password-protection" },
  { id: "access-password", section: "access", label: m.access_password, help: m.access_password_length, within: "password-protection" },
  { id: "access-confirm-password", section: "access", label: m.access_confirm_password, within: "password-protection" },
  { id: "dashboard-share", section: "access", label: m.access_share_title, help: m.access_share_unprotected, within: "network-interfaces" },
  { id: "network-interfaces", section: "access", label: m.access_interfaces, help: m.access_interfaces_help },
  { id: "access-origins-enabled", section: "access", label: m.access_origins_enabled, help: m.access_origins_enabled_help },
  { id: "access-origins", section: "access", label: m.access_domains, help: m.access_domains_help },
  { id: "dashboard-urls", section: "access", label: m.access_urls, help: m.access_urls_help },

  { id: "wheel-style", section: "wheel", label: m.settings_wheel_title, help: m.settings_wheel_desc },
  { id: "steer-lock", section: "wheel", label: m.settings_steer_rotation_label, help: m.settings_steer_rotation_desc },

  { id: "unit-system", section: "speed", label: m.settings_units_system_label, help: m.settings_units_desc },
  { id: "temperature-unit", section: "speed", label: m.label_temperature, help: m.settings_temperature_desc },

  { id: "sound-enabled", section: "sound", label: m.settings_sound_sector_blip, help: m.settings_sound_desc },
  { id: "sound-preset", section: "sound", label: m.settings_sound_preset },
  { id: "sound-url", section: "sound", label: m.settings_sound_url_label, help: m.settings_sound_url_desc, within: "sound-preset" },
  { id: "sound-volume", section: "sound", label: m.label_volume },
  { id: "countdown-volume", section: "sound", label: m.settings_sound_countdown_volume },
  { id: "proximity-beep-volume", section: "sound", label: m.settings_radio_proximity_beep_volume },

  { id: "voice-packs", section: "live-engineer", label: m.live_engineer_language_packs, help: m.live_engineer_language_packs_hint, available: "liveEngineer" },
  { id: "callout-language", section: "live-engineer", label: m.live_engineer_callout_language, help: m.live_engineer_callout_language_hint, available: "liveEngineer" },
  { id: "engineer-voice", section: "live-engineer", label: inGroup(m.live_engineer_voice_title, m.live_engineer_voice_select), available: "liveEngineer" },
  { id: "radio-static", section: "live-engineer", label: m.settings_radio_static, help: m.settings_radio_static_desc, available: "liveEngineer" },
  { id: "radio-volume", section: "live-engineer", label: m.settings_radio_volume, available: "liveEngineer" },
  { id: "radio-game", section: "live-engineer", label: m.settings_radio_by_game, available: "liveEngineer" },
  { id: "radio-spotter", section: "live-engineer", label: m.settings_radio_spotter, help: m.settings_radio_spotter_desc, available: "liveEngineer", within: "radio-game" },
  { id: "radio-race-engineer", section: "live-engineer", label: m.settings_radio_race_engineer, help: m.settings_radio_race_engineer_desc, available: "liveEngineer", within: "radio-game" },
  { id: "radio-stationary-callouts", section: "live-engineer", label: m.settings_radio_stationary_callouts, help: m.settings_radio_stationary_callouts_desc, available: "liveEngineer", within: "radio-game" },
  { id: "radio-experiment-laps", section: "live-engineer", label: m.settings_radio_experiment_laps, help: m.settings_radio_experiment_laps_desc, available: "liveEngineer", within: "radio-game" },
  { id: "radio-flags", section: "live-engineer", label: m.settings_radio_flags, help: m.settings_radio_flag_sectors_desc, available: "liveEngineer", within: "radio-game" },
  { id: "race-engineer-provider", section: "live-engineer", label: inGroup(m.race_engineer_settings_model_title, m.ai_provider_label), help: m.race_engineer_settings_model_desc, available: "liveEngineer" },
  { id: "race-engineer-model", section: "live-engineer", label: inGroup(m.race_engineer_settings_model_title, m.ai_model_label), help: m.race_engineer_fast_model_hint, available: "liveEngineer", within: "race-engineer-provider" },
  { id: "talk-by-voice", section: "live-engineer", label: m.race_engineer_settings_voice_title, help: m.race_engineer_settings_talk_desc, available: "liveEngineer" },
  { id: "voice-mode", section: "live-engineer", label: m.ai_voice_mode, help: m.race_engineer_voice_mode_hint, available: "liveEngineer" },
  { id: "microphone", section: "live-engineer", label: m.race_engineer_mic, help: m.race_engineer_mic_hint, available: "liveEngineer" },
  { id: "talk-key", section: "live-engineer", label: m.race_engineer_talk_key, help: m.race_engineer_talk_key_hint, available: "liveEngineer" },

  { id: "recording-frequency", section: "storage", label: m.recording_frequency_label, help: m.recording_frequency_description },
  { id: "recording-folder", section: "storage", label: m.storage_directory_active, help: m.storage_directory_structure_help },
  { id: "recording-layout", section: "storage", label: m.recording_layout_migration_title, help: m.recording_layout_migration_description, within: "recording-folder" },
  { id: "compress-recordings", section: "storage", label: m.storage_compress_now, help: m.storage_recording_files_desc_suffix },
  { id: "cache-size-limit", section: "storage", label: m.storage_cache_size_limit, help: m.storage_cache_desc },
  { id: "record-lmu-opponents", section: "storage", label: m.storage_record_lmu_opponents_label, help: m.storage_record_lmu_opponents_description },
  { id: "retention-downsample", section: "storage", label: m.storage_auto_downsample_label, help: m.storage_auto_downsample_description },
  { id: "retention-downsample-age", section: "storage", label: m.storage_downsample_after },
  { id: "retention-downsample-frequency", section: "storage", label: m.storage_downsample_frequency },
  { id: "retention-cleanup", section: "storage", label: m.storage_auto_cleanup_label, help: m.storage_auto_cleanup_desc },
  { id: "retention-delete-age", section: "storage", label: m.storage_delete_after },
  { id: "downsample-recordings", section: "storage", label: m.storage_downsample_title, help: m.storage_downsample_description },
  { id: "free-space", section: "storage", label: m.sessions_cleanup_free_space, help: m.sessions_cleanup_manual_explanation },
  { id: "opponent-removal", section: "storage", label: m.storage_opponents_remove, help: m.storage_opponents_scope },

  ...Object.entries(PROVIDER_KEY_LABELS).map(([provider, { label }]): SettingIndexEntry => ({ id: `ai-key-${provider}`, section: "ai", label: () => label, help: m.ai_add_key_hint })),
  { id: "chatgpt-account", section: "ai", label: () => "ChatGPT", help: m.ai_chatgpt_limit, within: "ai-key-openai" },
  { id: "codex-usage", section: "ai", label: m.ai_codex_usage, help: m.ai_codex_usage_scope, within: "ai-key-openai" },
  ...aiFeature("ai-analysis", m.ai_analysis_provider_title, m.ai_analysis_provider_desc, { reasoning: m.ai_reasoning_enabled, "thinking-budget": m.ai_thinking_label }),
  ...aiFeature("ai-chat", m.ai_chat_provider_title, m.ai_chat_provider_desc, { reasoning: m.ai_reasoning_enabled, "thinking-budget": m.ai_thinking_label }),
  ...aiFeature("ai-auto-tune", m.ai_auto_tune_provider_title, m.ai_auto_tune_provider_desc, {}),
  ...aiFeature("ai-race-engineer", m.settings_radio_race_engineer, m.race_engineer_settings_model_desc, {}),
  { id: "ai-driver-profile-background", section: "ai", label: m.ai_driver_profile_background_label, help: m.ai_driver_profile_background_desc },
  ...aiFeature("ai-driver-profile", m.ai_driver_profile_title, m.ai_driver_profile_desc, { "max-output-tokens": m.ai_max_output_tokens_label, "thinking-budget": m.ai_thinking_label }),

  { id: "diagnostics-download", section: "diagnostics", label: m.diag_download_button, help: m.diag_desc },
  { id: "lap-classification", section: "diagnostics", label: m.classification_migration_title },

  { id: "check-updates", section: "updates", label: m.updates_check_button },
  { id: "voice-update", section: "updates", label: m.live_engineer_package_card_title_unversioned, available: "liveEngineer" },
  { id: "lap-detection", section: "updates", label: m.diag_lap_detection_title },

  { id: "version", section: "about", label: m.about_version },
  { id: "latest-release", section: "about", label: m.about_latest_release },
];
