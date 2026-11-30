import type { OrbitControls } from "three/addons/controls/OrbitControls.js";

export type SpectateSceneViewport = {
  width: number;
  height: number;
  left: number;
  top: number;
  dpr: number;
};

export type SpectateScenePointerEvent = {
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel";
  pointerId: number;
  pointerType: string;
  button: number;
  clientX: number;
  clientY: number;
  pageX: number;
  pageY: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
};

export type SpectateSceneInputEvent = SpectateScenePointerEvent | {
  type: "wheel";
  clientX: number;
  clientY: number;
  deltaMode: number;
  deltaY: number;
  ctrlKey: boolean;
} | {
  type: "keydown" | "keyup";
  key: "Control";
};

export type SpectateSceneWorkerInput =
  | { type: "input"; event: SpectateSceneInputEvent }
  | { type: "viewport"; viewport: SpectateSceneViewport }
  | { type: "visibility"; visible: boolean };

/** OrbitControls' element and owner-document event targets, scoped to one worker scene. */
export class SpectateSceneOrbitSurface extends EventTarget {
  // Three types this parameter as HTMLElement, but uses only the surface below.
  readonly element = this as unknown as NonNullable<ConstructorParameters<typeof OrbitControls>[1]>;
  readonly ownerDocument = new EventTarget();
  readonly style = { cursor: "", touchAction: "" };
  private viewport: SpectateSceneViewport = { width: 1, height: 1, left: 0, top: 0, dpr: 1 };

  private readonly sendCapture: (pointerId: number, capture: boolean) => void;
  constructor(sendCapture: (pointerId: number, capture: boolean) => void) {
    super();
    this.sendCapture = sendCapture;
  }

  get clientWidth() { return Math.max(1, this.viewport.width); }
  get clientHeight() { return Math.max(1, this.viewport.height); }
  getBoundingClientRect() { return this.viewport; }

  resize(viewport: SpectateSceneViewport) {
    this.viewport = viewport;
  }

  setPointerCapture(pointerId: number) { this.sendCapture(pointerId, true); }
  releasePointerCapture(pointerId: number) { this.sendCapture(pointerId, false); }

  dispatch({ type, ...fields }: SpectateSceneInputEvent) {
    const target = type === "pointermove" || type === "pointerup" || type === "keydown" || type === "keyup"
      ? this.ownerDocument
      : this;
    target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields));
  }
}
