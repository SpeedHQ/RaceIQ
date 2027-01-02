import type { OverlayWidget } from "../../contracts/layout";
import { getAllGames } from "@raceiq/shared/games/registry";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { availableGameIdsForWidget } from "../../contracts/overlay-widget-availability";
import { m } from "@raceiq/client-platform/messages";

const WIDGET_COPY: Record<OverlayWidget, { title: () => string; explain: () => string }> = {
  driving: { title: m.streaming_driving_title, explain: m.streaming_driving_description },
  inputs: { title: m.streaming_inputs_title, explain: m.streaming_inputs_description },
  steering: { title: m.streaming_steering_title, explain: m.streaming_steering_description },
  timing: { title: m.streaming_timing_title, explain: m.streaming_timing_description },
  laps: { title: m.streaming_laps_title, explain: m.streaming_laps_description },
  pace: { title: m.streaming_pace_title, explain: m.streaming_pace_description },
  sectors: { title: m.streaming_sectors_title, explain: m.streaming_sectors_description },
  standings: { title: m.streaming_standings_title, explain: m.streaming_standings_description },
  nearby: { title: m.streaming_nearby_title, explain: m.streaming_nearby_description },
  tires: { title: m.streaming_tires_title, explain: m.streaming_tires_description },
  fuel: { title: m.streaming_fuel_title, explain: m.streaming_fuel_description },
  damage: { title: m.streaming_damage_title, explain: m.streaming_damage_description },
  ers: { title: m.streaming_ers_title, explain: m.streaming_ers_description },
  electronics: { title: m.streaming_electronics_title, explain: m.streaming_electronics_description },
  trackmap: { title: m.streaming_trackmap_title, explain: m.streaming_trackmap_description },
  gforce: { title: m.streaming_gforce_title, explain: m.streaming_gforce_description },
  weather: { title: m.streaming_weather_title, explain: m.streaming_weather_description },
  distance: { title: m.streaming_distance_title, explain: m.streaming_distance_description },
  recap: { title: m.streaming_recap_title, explain: m.streaming_recap_description },
  relative: { title: m.overlays_streaming_widget_relative_title, explain: m.overlays_streaming_widget_relative_description },
  radar: { title: m.overlays_streaming_widget_radar_title, explain: m.overlays_streaming_widget_radar_description },
  delta: { title: m.overlays_streaming_widget_delta_title, explain: m.overlays_streaming_widget_delta_description },
  session: { title: m.overlays_streaming_widget_session_title, explain: m.overlays_streaming_widget_session_description },
  flags: { title: m.overlays_streaming_widget_flags_title, explain: m.overlays_streaming_widget_flags_description },
  brakepoints: { title: m.overlays_streaming_widget_brakepoints_title, explain: m.overlays_streaming_widget_brakepoints_description },
  throttlepoints: { title: m.overlays_streaming_widget_throttlepoints_title, explain: m.overlays_streaming_widget_throttlepoints_description },
  pit: { title: m.overlays_streaming_widget_pit_title, explain: m.overlays_streaming_widget_pit_description },
  fuelgauge: { title: m.overlays_streaming_widget_fuelgauge_title, explain: m.overlays_streaming_widget_fuelgauge_description },
  tiregauges: { title: m.overlays_streaming_widget_tiregauges_title, explain: m.overlays_streaming_widget_tiregauges_description },
  segments: { title: m.overlays_streaming_widget_segments_title, explain: m.overlays_streaming_widget_segments_description },
  pitwindow: { title: m.overlays_streaming_widget_pitwindow_title, explain: m.overlays_streaming_widget_pitwindow_description },
  racetimeline: { title: m.race_timeline_title, explain: m.overlays_streaming_widget_racetimeline_description },
  race: { title: m.overlays_streaming_widget_race_title, explain: m.overlays_streaming_widget_race_description },
  experiment: { title: m.overlays_experiment_title, explain: m.overlays_experiment_description },
  menu: {
    title: m.overlays_streaming_widget_menu_title,
    explain: () => featureFlags().racePlanner ? m.overlays_streaming_widget_menu_description() : m.overlays_streaming_widget_menu_description_fuel_only(),
  },
};

export function overlayWidgetCopy(widget: OverlayWidget): { title: string; explain: string } {
  const copy = WIDGET_COPY[widget];
  return { title: copy.title(), explain: copy.explain() };
}

export function overlayWidgetAvailability(widget: OverlayWidget): string {
  const games = getAllGames();
  const names = availableGameIdsForWidget(widget, games.map((game) => game.id)).map((id) => games.find((game) => game.id === id)?.shortName ?? id);
  return names.length > 0 ? m.overlays_streaming_available_for({ games: names.join(", ") }) : m.overlays_streaming_available_none();
}
