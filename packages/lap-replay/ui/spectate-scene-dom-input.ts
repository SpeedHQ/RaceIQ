import type { SpectateScenePointerEvent, SpectateSceneViewport, SpectateSceneWorkerInput } from "./spectate-scene-worker-input";

export function readSpectateSceneViewport(container: HTMLElement, canvas: HTMLCanvasElement): SpectateSceneViewport {
  const { width, height } = container.getBoundingClientRect();
  const { left, top } = canvas.getBoundingClientRect();
  return { width, height, left, top, dpr: canvas.ownerDocument.defaultView?.devicePixelRatio || 1 };
}

function pointerInput(type: SpectateScenePointerEvent["type"], event: PointerEvent): SpectateScenePointerEvent {
  const { pointerId, pointerType, button, clientX, clientY, pageX, pageY, ctrlKey, metaKey, shiftKey } = event;
  return { type, pointerId, pointerType, button, clientX, clientY, pageX, pageY, ctrlKey, metaKey, shiftKey };
}

export function attachSpectateSceneInput(container: HTMLElement, canvas: HTMLCanvasElement, send: (message: SpectateSceneWorkerInput) => void) {
  const document = canvas.ownerDocument;
  const view = document.defaultView!;
  const listeners = new AbortController();
  const { signal } = listeners;
  const pointerListener = { signal, capture: true, passive: true };
  const pointers = new Map<number, SpectateScenePointerEvent>();
  const touchAction = canvas.style.getPropertyValue("touch-action");
  const touchActionPriority = canvas.style.getPropertyPriority("touch-action");
  let gestureType: string;
  let controlDown = false;
  let viewport: SpectateSceneViewport | undefined;
  let dprQuery: MediaQueryList | undefined;
  let moved = false;
  let visible: boolean | undefined;
  canvas.style.setProperty("touch-action", "none");

  const syncViewport = () => {
    moved = false;
    const next = readSpectateSceneViewport(container, canvas);
    if (viewport && next.width === viewport.width && next.height === viewport.height &&
      next.left === viewport.left && next.top === viewport.top && next.dpr === viewport.dpr) return;
    viewport = next;
    send({ type: "viewport", viewport });
  };
  const syncDpr = () => {
    if (!document.hidden && viewport?.dpr !== (view.devicePixelRatio || 1)) syncViewport();
  };
  const watchDpr = () => {
    dprQuery?.removeEventListener("change", watchDpr);
    const ratio = view.devicePixelRatio || 1;
    dprQuery = view.matchMedia(`(resolution: ${ratio}dppx)`);
    dprQuery.addEventListener("change", watchDpr);
    syncViewport();
  };
  const setPointerCapture = (pointerId: number, capture: boolean) => {
    // Worker replies can arrive after a pointer ends or a mouse reuses its ID.
    if (signal.aborted || capture !== pointers.has(pointerId) || canvas.hasPointerCapture(pointerId) === capture) return;
    if (capture) {
      try {
        canvas.setPointerCapture(pointerId);
      } catch (error) {
        // Synthetic events have no active native pointer; document listeners still forward them.
        if (!(error instanceof DOMException) || error.name !== "NotFoundError") throw error;
      }
    } else {
      canvas.releasePointerCapture(pointerId);
    }
  };
  const onPointerDown = (event: PointerEvent) => {
    if (pointers.has(event.pointerId)) return;
    // OrbitControls supports multi-touch, but not mouse/pen mixed with touch in one gesture.
    if (pointers.size && (gestureType !== "touch" || event.pointerType !== "touch")) return;
    gestureType = event.pointerType;
    const input = pointerInput("pointerdown", event);
    pointers.set(event.pointerId, input);
    // Capture before a worker round-trip so a drag can leave the canvas immediately.
    setPointerCapture(event.pointerId, true);
    syncViewport();
    send({ type: "input", event: input });
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!pointers.has(event.pointerId)) return;
    if (moved) syncViewport();
    const input = pointerInput("pointermove", event);
    pointers.set(event.pointerId, input);
    send({ type: "input", event: input });
  };
  const endPointer = (event: PointerEvent, type: "pointerup" | "pointercancel") => {
    if (pointers.delete(event.pointerId)) send({ type: "input", event: pointerInput(type, event) });
  };
  const setControlDown = (down: boolean) => {
    if (controlDown === down) return;
    controlDown = down;
    send({ type: "input", event: { type: down ? "keydown" : "keyup", key: "Control" } });
  };
  const resetInteraction = () => {
    setControlDown(false);
    for (const [id, event] of pointers) {
      pointers.delete(id);
      setPointerCapture(id, false);
      send({ type: "input", event: { ...event, type: "pointercancel" } });
    }
  };
  const syncVisibility = () => {
    const next = !document.hidden;
    if (next === visible) return;
    visible = next;
    if (next) syncViewport();
    else resetInteraction();
    send({ type: "visibility", visible });
  };

  canvas.addEventListener("pointerdown", onPointerDown, { signal, passive: true });
  document.addEventListener("pointermove", onPointerMove, pointerListener);
  document.addEventListener("pointerup", (event) => endPointer(event, "pointerup"), pointerListener);
  document.addEventListener("pointercancel", (event) => endPointer(event, "pointercancel"), pointerListener);
  canvas.addEventListener("lostpointercapture", (event) => endPointer(event, "pointercancel"), { signal });
  canvas.addEventListener("contextmenu", (event) => event.preventDefault(), { signal });
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    syncViewport();
    const { clientX, clientY, deltaMode, deltaY, ctrlKey } = event;
    send({ type: "input", event: { type: "wheel", clientX, clientY, deltaMode, deltaY, ctrlKey } });
  }, { signal, passive: false });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Control") setControlDown(true);
  }, pointerListener);
  document.addEventListener("keyup", (event) => {
    if (event.key === "Control") setControlDown(event.ctrlKey);
  }, pointerListener);
  document.addEventListener("visibilitychange", syncVisibility, { signal });
  view.addEventListener("blur", resetInteraction, { signal });
  view.addEventListener("resize", syncViewport, { signal });
  view.addEventListener("scroll", () => { moved = true; }, pointerListener);

  const observer = new ResizeObserver(syncViewport);
  observer.observe(container, { box: "device-pixel-content-box" });
  // Chromium can change DPR without dispatching resize or media-query events.
  // Read only the scalar while idle; measure layout only when DPR actually changes.
  const dprTimer = view.setInterval(syncDpr, 1000);
  watchDpr();
  syncVisibility();

  return {
    setPointerCapture,
    dispose() {
      if (signal.aborted) return;
      listeners.abort();
      observer.disconnect();
      view.clearInterval(dprTimer);
      dprQuery?.removeEventListener("change", watchDpr);
      for (const id of pointers.keys()) {
        if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      }
      pointers.clear();
      canvas.style.setProperty("touch-action", touchAction, touchActionPriority);
    },
  };
}
