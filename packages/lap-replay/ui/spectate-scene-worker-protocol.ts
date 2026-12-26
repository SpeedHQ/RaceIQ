import type { ReplaySceneAuthEffects, ReplayUnits, TrackMapBoundaries } from "../contracts/host";
import type { SpectatePlaybackUpdate } from "@raceiq/lap-replay-contracts";
import type { CarModelMode, EvoSceneState, SpectateSceneRuntime, TireTrailMode } from "./SpectateSceneRuntime";
import type { SpectateFocusMode } from "./spectate-focus";
import type { SpectateSceneViewport, SpectateSceneWorkerInput } from "./spectate-scene-worker-input";
import type { RaceLineSpread } from "./spectate-line-spread";
import type { FieldUpdate } from "./replay-field";
import type { ScenePair } from "./spectate-scene-parts";
import type { ReplaySceneryPreload } from "./replay-scenery-source";
import type { VenueStyle } from "@raceiq/scene-3d/rendering/venue-stream";
import type { GeneratedLine, LapExcursion } from "@raceiq/shared/racing/tracks/racing-line-contract";

export type SpectateSceneFetch = (path: string, init?: RequestInit) => Promise<Response>;
interface PersonalLineBanner {
  heading: string;
  value: string;
  detail: string | null;
}
export interface PersonalLineMarker {
  at: number;
  kind: "brake" | "throttle-on" | "throttle";
  banner: PersonalLineBanner;
}
export interface PersonalLineScene {
  line: Pick<GeneratedLine, "points" | "distance" | "phase">;
  markers: readonly PersonalLineMarker[];
  excursions: readonly Pick<LapExcursion, "startFrame" | "endFrame" | "maxWheelsOut">[];
}
type Theme = Record<string, string>;
type Outline = Parameters<SpectateSceneRuntime["setOutline"]>[0];
export type TireInfoSettings = Omit<Parameters<SpectateSceneRuntime["setTireInfo"]>[1], "fmtTemp"> & {
  temperatureLabel: string;
  temperatureUnit: ReplayUnits["temperatureUnit"];
};

export type SpectateSceneRequest =
  | { type: "init"; canvas: OffscreenCanvas; pair: ScenePair; playback: SpectatePlaybackUpdate; timeOrigin: number; forceWebGL: boolean; fpsCap: number; viewport: SpectateSceneViewport; visible: boolean; theme: Theme }
  | SpectateSceneWorkerInput
  | { type: "theme"; theme: Theme }
  | { type: "telemetry"; pair: ScenePair }
  | { type: "snapshot"; playback: SpectatePlaybackUpdate }
  | { type: "controller-ack"; id: number; playback: SpectatePlaybackUpdate; error?: string }
  | { type: "outline"; outline: Outline; boundaries: TrackMapBoundaries | null }
  | { type: "focus"; mode: SpectateFocusMode }
  | { type: "indicator-setting"; setting: "direction-lock" | "racing-line" | "input-wall" | "personal-line"; enabled: boolean }
  | { type: "personal-line"; scene: PersonalLineScene | null }
  | { type: "field"; field: FieldUpdate | null }
  | { type: "tire-trail-mode"; mode: TireTrailMode }
  | { type: "car-model-mode"; mode: CarModelMode }
  | { type: "tire-info"; enabled: boolean; options: TireInfoSettings }
  | { type: "start-scenery"; id: number; trackId: string; style: VenueStyle; preload?: ReplaySceneryPreload; warmAssetPaths?: string[] }
  | { type: "scenery-asset"; id: number; path: string; data: ArrayBuffer | undefined }
  | { type: "stop-scenery"; id: number }
  | { type: "frame"; id: number; index: number }
  | { type: "bitmap"; id: number }
  | { type: "retry" }
  | { type: "dispose" };

export type SpectateSceneReply =
  | { type: "dataset"; changed: Record<string, string> }
  | { type: "ready"; ready: boolean }
  | { type: "error"; message: string }
  | { type: "fatal"; error: Error }
  | { type: "racing-line"; available: boolean; spread: RaceLineSpread | null }
  | { type: "zoom"; position: number; available: boolean }
  | { type: "pointer-capture"; pointerId: number; capture: boolean }
  | { type: "scenery"; id: number; state: EvoSceneState }
  | { type: "measure"; id: number; name: string; start: number; duration: number; detail: unknown }
  | { type: "auth"; effects: ReplaySceneAuthEffects }
  | { type: "controller-action"; id: number; action: "pause" | "play" }
  | { type: "controller-action"; id: number; action: "seek"; side: "a" | "b"; index: number }
  | { type: "response"; id: number; bitmap?: ImageBitmap; error?: string }
  | { type: "disposed" };
