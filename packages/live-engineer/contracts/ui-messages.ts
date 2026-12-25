/** Paraglide messages used by the Live Engineer UI, supplied by the host. Signatures mirror `packages/client-platform/src/paraglide/messages`. */
export type ZeroArgMessageKey =
  | "common_cancel"
  | "common_disabled"
  | "common_enabled"
  | "label_language"
  | "label_live_engineer"
  | "label_games"
  | "label_radio"
  | "label_retry"
  | "live_engineer_package_description"
  | "live_engineer_package_error"
  | "live_engineer_package_in_use"
  | "live_engineer_tab_features"
  | "live_engineer_language_packs"
  | "live_engineer_language_packs_hint"
  | "live_engineer_package_install"
  | "live_engineer_package_installing"
  | "live_engineer_package_remove"
  | "live_engineer_package_removing"
  | "live_engineer_package_card_title_unversioned"
  | "live_engineer_package_title"
  | "live_engineer_voice_title"
  | "live_engineer_tts_path"
  | "live_engineer_voice_add"
  | "live_engineer_voice_name"
  | "live_engineer_voice_file"
  | "live_engineer_voice_button"
  | "live_engineer_voice_adding"
  | "live_engineer_voice_hint"
  | "live_engineer_voice_delete"
  | "live_engineer_voice_select"
  | "live_engineer_voice_gender_female"
  | "live_engineer_voice_gender_male"
  | "live_engineer_voice_err_invalid_audio"
  | "live_engineer_voice_err_invalid_name"
  | "live_engineer_voice_err_too_large"
  | "live_engineer_voice_err_unavailable"
  | "live_engineer_voice_err_export_failed"
  | "live_engineer_voice_err_failed"
  | "live_engineer_tts_path_hint"
  | "live_engineer_engine_install"
  | "live_engineer_engine_installing"
  | "live_engineer_engine_missing"
  | "live_engineer_engine_unsupported"
  | "live_engineer_callout_language"
  | "live_engineer_callout_language_hint"
  | "live_engineer_tts_status_starting"
  | "live_engineer_tts_status_ready"
  | "live_engineer_package_check_failed"
  | "live_engineer_package_details"
  | "live_engineer_package_never_checked"
  | "live_engineer_package_status_checking"
  | "live_engineer_package_status_missing"
  | "live_engineer_package_status_outdated"
  | "live_engineer_package_status_ready"
  | "live_engineer_package_status_update"
  | "live_engineer_package_update"
  | "radio_voice_pack_check_again"
  | "radio_voice_pack_checking"
  | "radio_voice_pack_download_link"
  | "radio_voice_pack_download_required"
  | "radio_voice_pack_install_docs"
  | "radio_voice_pack_install_guidance"
  | "radio_voice_pack_status_failed"
  | "radio_voice_pack_update_required"
  | "settings_radio_desc"
  | "settings_radio_race_engineer"
  | "settings_radio_race_engineer_desc"
  | "settings_radio_flag_sectors_all"
  | "settings_radio_flag_sectors_current"
  | "settings_radio_flag_sectors_desc"
  | "settings_radio_flag_sectors_next"
  | "settings_radio_flags"
  | "settings_radio_flags_desc"
  | "settings_radio_experiment_laps"
  | "settings_radio_experiment_laps_desc"
  | "settings_radio_save_failed"
  | "settings_radio_spotter"
  | "settings_radio_spotter_desc"
  | "settings_radio_static"
  | "settings_radio_static_desc"
  | "settings_radio_volume"
  | "settings_radio_stationary_callouts"
  | "settings_radio_stationary_callouts_desc";

export type LiveEngineerMessages = Record<ZeroArgMessageKey, () => string> & {
  live_engineer_package_contract: (inputs: { engine: NonNullable<unknown>; language: NonNullable<unknown> }) => string;
  live_engineer_engine_error: (inputs: { error: NonNullable<unknown> }) => string;
  live_engineer_tts_status_unavailable: (inputs: { reason: NonNullable<unknown> }) => string;
  live_engineer_callout_language_default: (inputs: { language: NonNullable<unknown> }) => string;
  live_engineer_package_installed: (inputs: { version: NonNullable<unknown> }) => string;
  live_engineer_package_card_title: (inputs: { version: NonNullable<unknown> }) => string;
  live_engineer_package_remove_title: (inputs: { language: NonNullable<unknown> }) => string;
  live_engineer_package_remove_body: (inputs: { language: NonNullable<unknown> }) => string;
  live_engineer_package_remove_failed: (inputs: { language: NonNullable<unknown> }) => string;
  live_engineer_package_language_installed: (inputs: { language: NonNullable<unknown>; version: NonNullable<unknown> }) => string;
  live_engineer_package_language_required: (inputs: { language: NonNullable<unknown>; version: NonNullable<unknown> }) => string;
  live_engineer_package_last_checked: (inputs: { time: NonNullable<unknown> }) => string;
  live_engineer_package_latest: (inputs: { version: NonNullable<unknown> }) => string;
  live_engineer_package_required: (inputs: { version: NonNullable<unknown> }) => string;
  live_engineer_package_required_contract: (inputs: { engine: NonNullable<unknown>; language: NonNullable<unknown> }) => string;
  live_engineer_package_update_to: (inputs: { version: NonNullable<unknown> }) => string;
  live_engineer_package_update_prompt: (inputs: { version: NonNullable<unknown> }) => string;
  radio_voice_pack_required_version: (inputs: { version: NonNullable<unknown>; engineVersion: NonNullable<unknown>; language: NonNullable<unknown> }) => string;
};
