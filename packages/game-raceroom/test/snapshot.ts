import { RACEROOM_MEMORY_SIZE } from "../src/layout";
import { R3E } from "../src/normalizer";

export { R3E };

export function snapshot(lap = 0, fraction = 0, invalid = false): Buffer {
  const bytes = Buffer.alloc(RACEROOM_MEMORY_SIZE);
  for (const [offset, value] of [
    [0, 3], [4, 6], [8, 2008], [12, 328], [R3E.model_id, 252],
    [R3E.layout_id, 263], [R3E.prev_lap_valid, -1], [R3E.completed_laps, lap], [R3E.current_lap_valid, invalid ? 0 : 1],
    [R3E.player_game_simulation_ticks, (lap * 60 + fraction * 60) * 400],
  ] as const) bytes.writeInt32LE(value, offset);
  bytes.writeDoubleLE((lap + fraction) * 60, R3E.player_game_simulation_time);
  bytes.write("RaceRoom Raceway", R3E.track_name);
  bytes.write("Grand Prix", R3E.layout_name);
  for (const [offset, value] of [
    [R3E.layout_length, 3000], [R3E.lap_distance_fraction, fraction], [R3E.lap_distance, fraction * 3000],
    [R3E.lap_time_current_self, fraction * 60], [R3E.lap_time_previous_self, lap ? 60 : -1],
    [R3E.car_speed, 50], [R3E.engine_rps, Math.PI * 200],
    [R3E.throttle_raw, 0.5], [R3E.sector_start_factors + 4, 1 / 3],
    [R3E.sector_start_factors + 8, 2 / 3], [R3E.time_delta_best_self, -0.25],
  ] as const) bytes.writeFloatLE(value, offset);
  bytes.writeDoubleLE(400 * Math.sin(fraction * 2 * Math.PI), R3E.player_position);
  bytes.writeDoubleLE(400 * Math.cos(fraction * 2 * Math.PI), R3E.player_position + 16);
  return bytes;
}
