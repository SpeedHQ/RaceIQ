import { installRendererTheme } from "@raceiq/scene-3d/rendering/css-values";
import type { ReplayModelResources } from "../contracts/host";
import type { ReplaySession, SpectatePlaybackUpdate } from "@raceiq/lap-replay-contracts";
import { createWarmSceneryRequest, type WarmSceneryRequest } from "./replay-scenery-assets";
import { ScenePartsReceiver } from "./spectate-scene-parts";
import { SpectateSceneRuntime, type SpectateRendererController } from "./SpectateSceneRuntime";
import { buildSpectateFocus } from "./spectate-focus";
import { createSpectateSampler, spectateTimeAt } from "./spectate-replay";
import { SpectateSceneOrbitSurface, type SpectateSceneViewport } from "./spectate-scene-worker-input";
import type { SpectateSceneFetch, SpectateSceneReply, SpectateSceneRequest } from "./spectate-scene-worker-protocol";

declare const self: Worker & Pick<Window, "location">;

type Send = (message: SpectateSceneReply, transfer?: Transferable[]) => void;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

interface RendererPlayback {
  controller: SpectateRendererController;
  update(value: SpectatePlaybackUpdate): void;
  updateTelemetry(pair: Pick<ReplaySession, "a" | "b">): void;
  acknowledge(id: number, value: SpectatePlaybackUpdate, error?: string): void;
  dispose(): void;
}

export function createRendererPlayback(pair: Pick<ReplaySession, "a" | "b">, initial: SpectatePlaybackUpdate, pageTimeOffset: number, send: Send): RendererPlayback {
  let { readFrame } = createSpectateSampler(pair.a, pair.b);
  const listeners = new Set<() => void>();
  const seeks = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  let latest = initial;
  let snapshot = initial.snapshot;
  let playback: { id: number; playing: boolean } | undefined;
  let nextId = 0;
  const publish = () => {
    snapshot = playback && latest.snapshot.playing !== playback.playing ? { ...latest.snapshot, playing: playback.playing } : latest.snapshot;
    for (const listener of listeners) listener();
  };
  const setPlaying = (playing: boolean) => {
    playback = { id: ++nextId, playing };
    send({ type: "controller-action", id: playback.id, action: playing ? "play" : "pause" });
    publish();
  };
  const controller: SpectateRendererController = {
    getSnapshot: () => snapshot,
    getFrameSnapshot: (now) => {
      if (playback) return snapshot;
      const time = spectateTimeAt(now + pageTimeOffset, snapshot.time, latest.playableUntil, snapshot.speed, latest.frameAnchor, latest.transition);
      return readFrame(snapshot, time, latest.selectedFrame);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    play: () => setPlaying(true),
    pause: () => setPlaying(false),
    seekFrame(side, index) {
      const id = ++nextId;
      const seek = Promise.withResolvers<void>();
      seeks.set(id, seek);
      send({ type: "controller-action", action: "seek", id, side, index });
      return seek.promise;
    },
  };
  return {
    controller,
    update(value) {
      latest = value;
      publish();
    },
    updateTelemetry(pair) {
      ({ readFrame } = createSpectateSampler(pair.a, pair.b));
    },
    acknowledge(id, value, error) {
      if (playback?.id === id) playback = undefined;
      latest = value;
      publish();
      const seek = seeks.get(id);
      if (!seek) return;
      seeks.delete(id);
      if (error !== undefined) seek.reject(new Error(error));
      else seek.resolve();
    },
    dispose() {
      listeners.clear();
      for (const seek of seeks.values()) seek.reject(new Error("Scene runtime disposed"));
      seeks.clear();
    },
  };
}

/** Connects the application's model catalog to the dedicated renderer. */
export function startSpectateSceneWorker(modelResources: (request: SpectateSceneFetch, gameId: ReplaySession["gameId"]) => ReplayModelResources) {
  const lifetime = new AbortController();
  const send: Send = (message, transfer) => {
    if (transfer) self.postMessage(message, transfer);
    else self.postMessage(message);
  };
  const request: SpectateSceneFetch = async (path, init) => {
    const signal = init?.signal ? AbortSignal.any([init.signal, lifetime.signal]) : lifetime.signal;
    const response = await fetch(path, { ...init, signal, mode: "same-origin", credentials: "same-origin" });
    if (!signal.aborted) {
      const csrf = response.ok ? response.headers.get("x-raceiq-csrf") : null;
      if (csrf !== null) send({ type: "auth", effects: { csrfToken: csrf || null } });
      if (response.status === 401 && !new URL(path, self.location.origin).pathname.startsWith("/api/auth/")) {
        send({ type: "auth", effects: { unauthorized: true } });
      }
    }
    return response;
  };

  const parts = new ScenePartsReceiver();
  let scene: {
    pair: ReplaySession;
    runtime: SpectateSceneRuntime;
    orbit: SpectateSceneOrbitSurface;
    playback: RendererPlayback;
  } | undefined;
  let scenery: { id: number; stop?: () => void; assets?: WarmSceneryRequest } | undefined;
  let disposing = false;
  const stopScenery = () => {
    const previous = scenery;
    scenery = undefined;
    previous?.stop?.();
    previous?.assets?.close();
  };
  const resize = (runtime: SpectateSceneRuntime, orbit: SpectateSceneOrbitSurface, viewport: SpectateSceneViewport) => {
    orbit.resize(viewport);
    runtime.resize(viewport.width, viewport.height, viewport.dpr);
  };
  const finish = async (id: number, result: Promise<void | ImageBitmap>) => {
    let bitmap: void | ImageBitmap = undefined;
    try {
      bitmap = await result;
      if (disposing) {
        if (bitmap) bitmap.close();
      } else if (bitmap) send({ type: "response", id, bitmap }, [bitmap]);
      else send({ type: "response", id });
    } catch (error) {
      if (bitmap) bitmap.close();
      if (!disposing) send({ type: "response", id, error: errorMessage(error) });
    }
  };
  const dispose = async () => {
    disposing = true;
    lifetime.abort();
    scenery?.assets?.close();
    scenery = undefined;
    scene?.playback.dispose();
    try {
      await scene?.runtime.dispose();
    } finally {
      scene = undefined;
      send({ type: "disposed" });
    }
  };

  self.onmessage = ({ data }: MessageEvent<SpectateSceneRequest>) => {
    if (disposing) return;
    if (data.type === "dispose") {
      void dispose().catch(console.error);
      return;
    }
    try {
      if (data.type === "init") {
        if (scene) throw new Error("Spectate scene already initialized");
        installRendererTheme(data.theme);
        const orbit = new SpectateSceneOrbitSurface((pointerId, capture) => send({ type: "pointer-capture", pointerId, capture }));
        orbit.resize(data.viewport);
        const pair = parts.receive(data.pair);
        const playback = createRendererPlayback(pair, data.playback, performance.timeOrigin - data.timeOrigin, send);
        const runtime = new SpectateSceneRuntime({
          canvas: data.canvas,
          orbitElement: orbit.element,
          publishDataset: changed => send({ type: "dataset", changed }),
          publishMeasure: measure => {
            if (!scenery) return;
            send({ type: "measure", id: scenery.id, name: measure.name, start: performance.timeOrigin + measure.startTime, duration: measure.duration, detail: measure.detail });
          },
        }, pair, playback.controller,
        ready => send({ type: "ready", ready }), message => send({ type: "error", message }),
        (position, available) => send({ type: "zoom", position, available }),
        data.forceWebGL, data.fpsCap, modelResources(request, pair.gameId),
        (available, spread) => send({ type: "racing-line", available, spread }));
        scene = { pair, runtime, orbit, playback };
        runtime.resize(data.viewport.width, data.viewport.height, data.viewport.dpr);
        runtime.setVisible(data.visible);
        return;
      }
      if (!scene) throw new Error("Spectate scene not initialized");
      const { pair, runtime, orbit, playback } = scene;
      switch (data.type) {
        case "input": orbit.dispatch(data.event); break;
        case "viewport": resize(runtime, orbit, data.viewport); break;
        case "visibility": runtime.setVisible(data.visible); break;
        case "theme": installRendererTheme(data.theme); runtime.refreshTheme(); break;
        case "telemetry":
          scene.pair = parts.receive(data.pair);
          playback.updateTelemetry(scene.pair);
          runtime.updateTelemetry(scene.pair);
          break;
        case "snapshot": playback.update(data.playback); break;
        case "controller-ack": playback.acknowledge(data.id, data.playback, data.error); break;
        case "outline": runtime.setOutline(data.outline, data.boundaries); break;
        case "focus": runtime.setFocus(buildSpectateFocus(pair, data.mode)); break;
        case "indicator-setting":
          if (data.setting === "direction-lock") runtime.setDirectionLock(data.enabled);
          else if (data.setting === "input-wall") runtime.setInputWall(data.enabled);
          else if (data.setting === "personal-line") runtime.setPersonalLine(data.enabled);
          else runtime.setRacingLine(data.enabled);
          break;
        case "personal-line": runtime.setPersonalLineScene(data.scene); break;
        case "field": runtime.setField(data.field); break;
        case "tire-trail-mode": runtime.setTireTrailMode(data.mode); break;
        case "car-model-mode": runtime.setCarModelMode(data.mode); break;
        case "tire-info": {
          const { temperatureLabel, temperatureUnit, ...options } = data.options;
          const fahrenheit = temperatureUnit === "F";
          runtime.setTireInfo(data.enabled, {
            ...options, fmtTemp: value => `${(fahrenheit ? (value * 9) / 5 + 32 : value).toFixed(0)}${temperatureLabel}`,
          });
          break;
        }
        case "start-scenery": {
          stopScenery();
          const assets = data.warmAssetPaths?.length ? createWarmSceneryRequest(data.warmAssetPaths, request) : undefined;
          const active = { id: data.id, assets, stop: undefined as (() => void) | undefined };
          scenery = active;
          active.stop = runtime.startEvoScene(data.trackId, data.style, assets?.request ?? request, state => {
            if (scenery !== active) return;
            if (state !== "loading" && state !== "ready") assets?.close();
            send({ type: "scenery", id: data.id, state });
          }, data.preload);
          break;
        }
        case "scenery-asset":
          if (scenery?.id === data.id) scenery.assets?.accept(data.path, data.data);
          break;
        case "stop-scenery": if (scenery?.id === data.id) stopScenery(); break;
        case "frame": void finish(data.id, runtime.requestFrame(data.index)); break;
        case "bitmap": void finish(data.id, runtime.captureBitmap()); break;
        case "retry": runtime.retry(); break;
      }
    } catch (error) {
      send({ type: "fatal", error: error instanceof Error ? error : new Error(String(error)) });
    }
  };
}
