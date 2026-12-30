import { useSyncExternalStore } from "react";
import { Pause, Play } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import type { CarReading, CoachingCamera, CoachingScene, Pedal } from "./coaching-scene";

const PEDAL_TEXT: Record<Pedal, () => string> = {
  brake: m.label_braking,
  coast: m.spectate_live_coasting,
  partial: m.spectate_analytics_partial,
  full: m.racing_line_map_full_throttle,
};
const PEDAL_TONE: Record<Pedal, string> = { brake: "text-(--status-danger)", coast: "text-app-text", partial: "text-app-text", full: "text-(--status-success)" };

function Reading({ dot, name, reading, units }: { dot: string; name: string; reading: CarReading | null; units: ReturnType<typeof useUnits> }) {
  return (
    <div className="grid grid-cols-[10px_auto_30px_40px_7.5rem] items-center gap-1.5 whitespace-nowrap">
      <span aria-hidden="true" className={`size-[9px] rounded-full ${dot}`} />
      <span className="min-w-12">{name}</span>
      <b className="text-right font-semibold text-app-text tabular-nums">{reading ? Math.round(units.speed(reading.speedMps)) : "–"}</b>
      <span>{units.speedLabel}</span>
      {reading && <span className={PEDAL_TONE[reading.pedal]}>{PEDAL_TEXT[reading.pedal]()}</span>}
    </div>
  );
}

/** Drives both cars through the corner and picks the camera. */
export function PlaybackBar({ scene, units }: { scene: CoachingScene; units: ReturnType<typeof useUnits> }) {
  const { camera, playing, progress, you, target } = useSyncExternalStore(scene.subscribe, scene.snapshot);
  const canDrive = target !== null;
  const idle = camera === "lap" || !canDrive ? "hidden @4xl/workspace:invisible" : "";
  const cameras: { value: CoachingCamera; label: string }[] = [
    ...(canDrive ? [{ value: "corner" as const, label: m.label_corner() }, { value: "drive" as const, label: m.coaching_3d_camera_drive() }] : []),
    { value: "lap", label: m.review_whole_lap() },
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[1.25rem] bg-app-card px-2.5 py-2 text-app-detail text-app-text-secondary @4xl/workspace:flex-nowrap">
      <button type="button" disabled={!canDrive} aria-label={playing ? m.common_pause() : m.coaching_3d_play()} onClick={() => scene.togglePlay()}
        className="grid size-11 flex-none cursor-pointer place-items-center rounded-full bg-app-text text-app-bg outline-none focus-visible:ring-2 focus-visible:ring-app-accent focus-visible:ring-offset-2 focus-visible:ring-offset-app-card disabled:cursor-default disabled:opacity-40">
        {playing ? <Pause aria-hidden="true" className="size-4.5 fill-current" /> : <Play aria-hidden="true" className="size-4.5 fill-current" />}
      </button>
      <input type="range" min={0} max={1000} step={1} value={Math.round(progress * 1000)} aria-label={m.coaching_3d_position()} aria-valuetext={`${Math.round(progress * 100)}%`}
        onChange={(event) => scene.seek(Number(event.target.value) / 1000)}
        className={`order-3 h-8 min-w-20 flex-[1_1_100%] accent-app-accent @4xl/workspace:order-none @4xl/workspace:flex-1 ${idle}`} />
      <div className={`flex-1 @4xl/workspace:flex-none ${idle}`}>
        <Reading dot="bg-app-accent" name={m.lap_pace_you()} reading={you} units={units} />
        <Reading dot="bg-app-text" name={m.racing_line_target()} reading={target} units={units} />
      </div>
      <div className="order-4 flex flex-[1_1_100%] justify-center @4xl/workspace:order-none @4xl/workspace:flex-none">
        <ToggleGroup03 variant="pills" ariaLabel={m.coaching_3d_camera()} value={camera} options={cameras}
          onValueChange={(value) => { if (value === "corner" || value === "drive" || value === "lap") scene.setCamera(value); }} />
      </div>
    </div>
  );
}
