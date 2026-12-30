import { m } from "@raceiq/client-platform/messages";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import type { EvoSceneState } from "./SpectateSceneRuntime";

const sceneryMessages: Partial<Record<EvoSceneState | "off", (game: { game: string }) => string>> = {
  loading: (game) => m.spectate_track_scene_loading(game),
  "not-found": (game) => m.spectate_track_scene_not_found(game),
  unavailable: (game) => m.spectate_track_scene_unavailable(game),
  error: (game) => m.spectate_track_scene_error(game),
};

export function SceneryStatus({ game, state }: { game: string; state: EvoSceneState | "off" }) {
  const message = sceneryMessages[state]?.({ game });
  return (
    <div role="status" data-evo-scene-status="" className="pointer-events-none absolute bottom-3 left-16 right-3 z-40 flex sm:right-auto">
      {message && (
        <span className="max-w-sm rounded-sm border border-app-border bg-app-surface/90 p-2 text-app-label text-app-text-secondary">
          {message}
        </span>
      )}
    </div>
  );
}

function calibrationText(calibration: TrackProjection["calibration"], measured: boolean): string {
  if (calibration) return m.spectate_view_reference_lap_residual({ lap: calibration.referenceLapId, residual: calibration.meanErrorM.toFixed(1) });
  return measured ? m.spectate_view_calibration_unavailable() : m.spectate_view_uncalibrated_frame();
}

function placementText(projection: TrackProjection | null | undefined, measured: boolean): string {
  if (measured) return m.replay_track_measured();
  return projection ? m.replay_track_projected() : m.replay_track_unavailable();
}

/** Says how far the iRacing track picture can be trusted. */
function TrackProvenance({ projection, measured }: { projection: TrackProjection | null | undefined; measured: boolean }) {
  const calibration = projection?.calibration;
  return (
    <div
      data-iracing-geometry-provenance=""
      role="note"
      title={calibrationText(calibration, measured)}
      className="rounded-sm border border-app-border bg-app-surface/90 px-2 py-1 text-app-label text-app-text-secondary"
    >
      {placementText(projection, measured)}{!calibration && measured ? ` · ${m.spectate_geometry_unavailable()}` : ""}
    </div>
  );
}

const errorDetails: Record<string, () => string> = {
  "scene.model-unavailable": () => m.spectate_model_unavailable(),
  "scene.pose-unavailable": () => m.spectate_pose_unavailable(),
};

function SceneError({ error, onRetry }: { error: string; onRetry: () => void }) {
  const detail = Object.hasOwn(errorDetails, error) ? errorDetails[error]!() : m.spectate_renderer_unavailable();
  return (
    <div role="alert" className="absolute inset-x-4 top-4 z-10 flex items-center justify-between gap-3 border border-app-border bg-app-surface p-3 text-app-body text-app-text">
      <span>
        {m.spectate_scene_error({ detail })}
      </span>
      <button type="button" className="rounded-sm border border-app-border-input px-3 py-1 text-app-label text-app-text-secondary hover:text-app-accent" onClick={onRetry}>
        {m.spectate_retry()}
      </button>
    </div>
  );
}

/** Names the cars the scene draws without; `carStates` holds lap A's, then lap B's in a comparison. */
function MissingCars({ carStates, onRetry }: { carStates: readonly string[]; onRetry: () => void }) {
  const compare = carStates.length > 1;
  if (!carStates.some((state) => state.endsWith("unavailable"))) return null;
  return (
    <div role={compare ? "status" : "alert"} className="max-w-[16rem] rounded-sm border border-app-border bg-app-surface/90 p-2 text-app-label text-status-unavailable">
      {carStates.map((state, index) =>
        state.endsWith("unavailable") ? (
          <p key={index}>
            {compare ? `${index === 0 ? "A" : "B"}: ` : ""}{state === "model-unavailable" ? m.spectate_model_unavailable() : m.spectate_pose_unavailable()}
          </p>
        ) : null,
      )}
      <button type="button" className="mt-1 text-app-accent" onClick={onRetry}>
        {m.spectate_retry()}
      </button>
    </div>
  );
}

/** Notes at the top right, in the space the circuit overview leaves free. */
export function SceneNotes({ besideOverview, gameId, projection, measured, error, ready, carStates, onRetry }: {
  besideOverview: boolean;
  gameId: GameId;
  projection: TrackProjection | null | undefined;
  measured: boolean;
  error: string | null;
  ready: boolean;
  carStates: readonly string[];
  onRetry: () => void;
}) {
  const width = besideOverview ? "max-w-[9.75rem] @xl/scene:max-w-[min(20rem,calc(100%-360px-2.25rem))]" : "max-w-[min(20rem,calc(100%-5rem))]";
  return <div data-scene-notes="" className={`absolute right-3 top-3 z-20 flex flex-col items-end gap-2 ${width}`}>
    {gameId === "iracing" && <TrackProvenance projection={projection} measured={measured} />}
    {ready && !error && <MissingCars carStates={carStates} onRetry={onRetry} />}
  </div>;
}

/** What stands between the driver and the scene: loading or a failed renderer. */
export function SceneNotice({ error, ready, onRetry }: { error: string | null; ready: boolean; onRetry: () => void }) {
  if (error) return <SceneError error={error} onRetry={onRetry} />;
  if (ready) return null;
  return (
    <div role="status" className="absolute inset-x-4 top-4 z-10 border border-app-border bg-app-surface p-3 text-app-label text-app-text-secondary">
      {m.spectate_scene_loading()}
    </div>
  );
}
