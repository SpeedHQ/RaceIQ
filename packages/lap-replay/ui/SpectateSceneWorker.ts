import { captureRendererTheme, observeRendererTheme } from "@raceiq/scene-3d/rendering/css-values";
import type { VenueStyle } from "@raceiq/scene-3d/rendering/venue-stream";
import type { TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { applyFetchAuthEffects, authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import type { TrackMapBoundaries } from "../contracts/host";
import type { ReplaySession, SpectateController } from "@raceiq/lap-replay-contracts";
import type { CarModelMode, EvoSceneState, TireTrailMode } from "./SpectateSceneRuntime";
import { attachSpectateSceneInput, readSpectateSceneViewport } from "./spectate-scene-dom-input";
import type { SpectateFocusMode } from "./spectate-focus";
import { ScenePartsSender } from "./spectate-scene-parts";
import type { PersonalLineScene, SpectateSceneReply, SpectateSceneRequest, TireInfoSettings } from "./spectate-scene-worker-protocol";
import type { RaceLineSpread } from "./spectate-line-spread";
import type { FieldUpdate } from "./replay-field";
import { takeReplaySceneryPreload } from "./useReplaySceneryPreload";

type SceneCallbacks = {
  ready: (ready: boolean, canvas: HTMLCanvasElement) => void;
  error: (message: string, canvas: HTMLCanvasElement) => void;
  zoom: (position: number, available: boolean) => void;
  racingLine: (available: boolean, spread: RaceLineSpread | null) => void;
};

/** Keeps DOM and the authoritative playback controller on the page. */
export class SpectateSceneWorker {
  readonly canvas: HTMLCanvasElement;
  private worker: Worker | null = null;
  private disposed = false;
  private cleanupInput?: () => void;
  private pointerCapture?: (pointerId: number, capture: boolean) => void;
  private cleanupTheme?: () => void;
  private unsubscribe?: () => void;
  private applyingControllerAction = false;
  private nextId = 0;
  private scenery?: { id: number; onState: (state: EvoSceneState) => void; abort?: AbortController };
  private readonly requests = new Map<number, {
    resolve: (bitmap?: ImageBitmap) => void;
    reject: (error: Error) => void;
  }>();
  private frameError = new Error("Scene runtime unavailable");

  private readonly controller: SpectateController;
  private readonly gameId: ReplaySession["gameId"];
  private readonly callbacks: SceneCallbacks;
  private readonly parts = new ScenePartsSender();
  private pair: ReplaySession;
  constructor(container: HTMLElement, pair: ReplaySession, projection: TrackProjection | null, controller: SpectateController,
    callbacks: SceneCallbacks, forceWebGL: boolean, fpsCap: number) {
    this.controller = controller;
    this.gameId = pair.gameId;
    this.pair = pair;
    this.callbacks = callbacks;
    const canvas = this.canvas = container.ownerDocument.createElement("canvas");
    canvas.style.cssText = "width:100%;height:100%;display:block;touch-action:none";
    canvas.dataset.evoSceneVisible = "false";
    container.append(canvas);
    try {
      const viewport = readSpectateSceneViewport(container, canvas);
      const theme = captureRendererTheme();
      const worker = this.worker = new Worker(new URL("./replay-renderer.worker.ts", import.meta.url), { type: "module", name: "raceiq-replay-renderer" });
      worker.onmessage = this.receive;
      worker.onerror = event => {
        event.preventDefault();
        this.fail(event.error instanceof Error ? event.error : new Error(event.message || "Replay renderer worker failed"));
      };
      worker.onmessageerror = () => this.fail(new Error("Replay renderer worker response unavailable"));
      const offscreen = canvas.transferControlToOffscreen();
      worker.postMessage({
        type: "init", canvas: offscreen, pair: this.parts.prepare(pair, projection), playback: controller.getPlaybackUpdate(), timeOrigin: performance.timeOrigin, forceWebGL, fpsCap, theme, viewport,
        visible: !canvas.ownerDocument.hidden,
      } satisfies SpectateSceneRequest, [offscreen]);
      const input = attachSpectateSceneInput(container, canvas, this.send);
      this.cleanupInput = input.dispose;
      this.pointerCapture = input.setPointerCapture;
      this.cleanupTheme = observeRendererTheme(theme => this.send({ type: "theme", theme }));
      this.unsubscribe = controller.subscribe(() => {
        if (!this.applyingControllerAction) this.send({ type: "snapshot", playback: controller.getPlaybackUpdate() });
      });
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  updateTelemetry(pair: ReplaySession, projection: TrackProjection | null) {
    if (this.pair === pair) return;
    this.pair = pair;
    this.send({ type: "telemetry", pair: this.parts.prepare(pair, projection) });
  }

  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  setOutline(outline: readonly { x: number; z: number }[] | null, boundaries: TrackMapBoundaries | null) {
    this.send({ type: "outline", outline, boundaries });
  }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  setFocus(mode: SpectateFocusMode) { this.send({ type: "focus", mode }); }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  setDirectionLock(enabled: boolean) { this.send({ type: "indicator-setting", setting: "direction-lock", enabled }); }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  setCarModelMode(mode: CarModelMode) { this.send({ type: "car-model-mode", mode }); }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  setTireTrailMode(mode: TireTrailMode) { this.send({ type: "tire-trail-mode", mode }); }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  setTireInfo(enabled: boolean, options: TireInfoSettings) { this.send({ type: "tire-info", enabled, options }); }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  setRacingLine(enabled: boolean) { this.send({ type: "indicator-setting", setting: "racing-line", enabled }); }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  setPersonalLine(enabled: boolean) { this.send({ type: "indicator-setting", setting: "personal-line", enabled }); }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  setPersonalLineScene(scene: PersonalLineScene | null) { this.send({ type: "personal-line", scene }); }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  setField(field: FieldUpdate | null) { this.send({ type: "field", field }); }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  setInputWall(enabled: boolean) { this.send({ type: "indicator-setting", setting: "input-wall", enabled }); }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  startEvoScene(trackId: string, style: VenueStyle, onState: (state: EvoSceneState) => void) {
    if (!this.worker) return;
    const previous = this.scenery;
    if (previous) {
      previous.abort?.abort();
      this.send({ type: "stop-scenery", id: previous.id });
      if (!this.worker) return;
    }
    const id = ++this.nextId;
    const preload = takeReplaySceneryPreload(authenticatedFetch, this.gameId, trackId);
    const active = this.scenery = { id, onState, abort: preload?.abort };
    onState("loading");
    if (preload) {
      void preload.result.then(result => {
        if (this.scenery !== active) return;
        const assets = preload.takeAssets();
        this.send({
          type: "start-scenery", id, trackId, style, preload: result,
          warmAssetPaths: assets.length ? assets.map(([path]) => path) : undefined,
        }, "base" in result ? [result.base] : undefined);
        for (const [path, pending] of assets) {
          void pending.then(data => {
            if (this.scenery === active && !preload.abort.signal.aborted) {
              this.send({ type: "scenery-asset", id, path, data }, data ? [data] : undefined);
            }
          });
        }
      });
    } else {
      this.send({ type: "start-scenery", id, trackId, style });
    }
    return () => {
      if (this.scenery?.id !== id) return;
      active.abort?.abort();
      this.scenery = undefined;
      this.send({ type: "stop-scenery", id });
    };
  }

  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  async requestFrame(index: number): Promise<void> {
    await this.request({ type: "frame", id: ++this.nextId, index });
  }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  async captureBitmap(): Promise<ImageBitmap> {
    const bitmap = await this.request({ type: "bitmap", id: ++this.nextId });
    if (!bitmap) throw new Error("Scene capture unavailable");
    return bitmap;
  }
  // fallow-ignore-next-line unused-class-member -- SpectateScene.tsx calls this through useRef<SpectateSceneWorker | null>().current, which fallow does not resolve
  retry() {
    if (!this.worker) return false;
    this.send({ type: "retry" });
    return this.worker !== null;
  }

  private request(message: Extract<SpectateSceneRequest, { type: "frame" | "bitmap" }>): Promise<ImageBitmap | undefined> {
    if (!this.worker) return Promise.reject(this.frameError);
    const { promise, resolve, reject } = Promise.withResolvers<ImageBitmap | undefined>();
    this.requests.set(message.id, { resolve, reject });
    this.send(message);
    return promise;
  }
  private send = (message: SpectateSceneRequest, transfer?: Transferable[]) => {
    try {
      if (transfer) this.worker?.postMessage(message, transfer);
      else this.worker?.postMessage(message);
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  };
  private receive = ({ data }: MessageEvent<SpectateSceneReply>) => {
    if (this.disposed || !this.worker) {
      if (data.type === "response") data.bitmap?.close();
      return;
    }
    switch (data.type) {
      case "dataset": Object.assign(this.canvas.dataset, data.changed); break;
      case "ready": this.callbacks.ready(data.ready, this.canvas); break;
      case "error": this.callbacks.error(data.message, this.canvas); break;
      case "fatal": this.fail(data.error); break;
      case "racing-line": this.callbacks.racingLine(data.available, data.spread); break;
      case "zoom": this.callbacks.zoom(data.position, data.available); break;
      case "pointer-capture": this.pointerCapture?.(data.pointerId, data.capture); break;
      case "scenery": {
        const active = this.scenery;
        if (active?.id !== data.id) break;
        if (data.state !== "loading" && data.state !== "ready") {
          active.abort?.abort();
          active.abort = undefined;
        }
        active.onState(data.state);
        break;
      }
      case "auth": applyFetchAuthEffects(data.effects.csrfToken, data.effects.unauthorized === true); break;
      case "measure":
        if (this.scenery?.id !== data.id) break;
        performance.clearMeasures(data.name);
        performance.measure(data.name, { start: Math.max(0, data.start - performance.timeOrigin), duration: data.duration, detail: data.detail });
        break;
      case "controller-action": {
        // The ack replaces the snapshot published synchronously by this command.
        this.applyingControllerAction = true;
        let error: string | undefined;
        try {
          if (data.action === "seek") this.controller.seekFrame(data.side, data.index);
          else this.controller[data.action]();
        } catch (reason) {
          error = reason instanceof Error ? reason.message : String(reason);
        } finally {
          this.applyingControllerAction = false;
        }
        this.send({ type: "controller-ack", id: data.id, playback: this.controller.getPlaybackUpdate(), error });
        break;
      }
      case "response": {
        const pending = this.requests.get(data.id);
        if (!pending) {
          data.bitmap?.close();
          break;
        }
        this.requests.delete(data.id);
        if (data.error !== undefined) pending.reject(new Error(data.error));
        else pending.resolve(data.bitmap);
        break;
      }
    }
  };
  private detach(error: Error) {
    this.frameError = error;
    this.scenery?.abort?.abort();
    this.scenery = undefined;
    for (const request of this.requests.values()) request.reject(error);
    this.requests.clear();
    this.unsubscribe?.();
    this.cleanupTheme?.();
    this.cleanupInput?.();
    this.unsubscribe = this.cleanupTheme = this.cleanupInput = this.pointerCapture = undefined;
  }
  private fail(error: Error) {
    const worker = this.worker;
    this.worker = null;
    worker?.terminate();
    this.detach(error);
    console.error("Spectate renderer worker failed", error);
    this.callbacks.ready(false, this.canvas);
    this.callbacks.error("scene.renderer-init", this.canvas);
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const worker = this.worker;
    this.worker = null;
    this.detach(new Error("Scene runtime disposed"));
    this.canvas.remove();
    if (!worker) return;
    // Release worker resources normally; don't keep a wedged GPU worker alive.
    const terminate = () => {
      clearTimeout(deadline);
      worker.terminate();
    };
    const deadline = setTimeout(terminate, 5000);
    worker.onerror = worker.onmessageerror = terminate;
    worker.onmessage = ({ data }: MessageEvent<SpectateSceneReply>) => {
      if (data.type === "disposed") terminate();
      else if (data.type === "response") data.bitmap?.close();
    };
    try {
      worker.postMessage({ type: "dispose" } satisfies SpectateSceneRequest);
    } catch {
      terminate();
    }
  }
}
