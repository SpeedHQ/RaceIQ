import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import { Vector3 } from "three";
import {
  alignmentScene,
  homeCamera,
  type AlignmentScene,
  type Display,
  type Pane,
  type Projection,
} from "./alignment-scene";
import type { Fit, Model } from "./library";

type Tool = "Move" | "Rotate" | "Scale";
const tools = ["Move", "Rotate", "Scale"] as const;
const views = ["top", "side", "front"] as const;
const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, n));
export function FitPreview({
  model,
  fit,
  update,
  onReady,
  labels,
  errorLabel,
  ground,
}: {
  model: Model;
  fit?: Fit;
  update: (f: Fit) => void;
  onReady: (ok: boolean) => void;
  labels: Record<(typeof views)[number], string>;
  errorLabel: string;
  ground: RefObject<(() => number | undefined) | null>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    elements = useRef<(HTMLDivElement | null)[]>([]),
    scene = useRef<AlignmentScene | null>(null);
  const [tool, setTool] = useState<Tool>("Move"),
    [snap, setSnap] = useState(false),
    [projection, setProjection] = useState<Projection>("top"),
    [solo, setSolo] = useState<number | null>(null);
  const [display, setDisplay] = useState<Display>({
      grid: true,
      drivetrain: true,
      wireframe: false,
      opacity: 48,
    }),
    [dimensions, setDimensions] = useState(true),
    [failed, setFailed] = useState(false);
  const [cameras, setCameras] = useState(() => views.map(homeCamera));
  const panes = (): Pane[] =>
    elements.current.flatMap((element, i) =>
      element
        ? [
            {
              element,
              projection: i === 0 ? projection : views[i]!,
              camera: cameras[i]!,
            },
          ]
        : [],
    );
  const draw = () => scene.current?.draw(model, panes(), display);
  const redraw = useRef(draw);
  redraw.current = draw;
  useLayoutEffect(() => {
    onReady(false);
    setFailed(false);
    if (!canvas.current || !model.hasModel || !model.modelPath) {
      setFailed(true);
      return;
    }
    try {
      scene.current = alignmentScene(canvas.current, model, (ok) => {
        setFailed(!ok);
        onReady(ok);
        redraw.current();
      });
    } catch {
      setFailed(true);
      return;
    }
    ground.current = () => scene.current?.bounds()?.min.y;
    const observer = new ResizeObserver(() => redraw.current());
    observer.observe(canvas.current);
    elements.current.forEach((el) => el && observer.observe(el));
    return () => {
      observer.disconnect();
      scene.current?.dispose();
      scene.current = null;
      ground.current = null;
    };
  }, [model.modelPath, model.hasModel, onReady, ground]);
  useLayoutEffect(draw);
  function resetCamera() {
    setCameras(views.map(homeCamera));
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        (e.target instanceof HTMLElement &&
          (e.target.isContentEditable ||
            e.target.closest("input,select,textarea,[role=combobox]")))
      )
        return;
      const index = "wer".indexOf(e.key.toLowerCase());
      if (index >= 0 && e.key.length === 1) setTool(tools[index]!);
      else if (e.key.toLowerCase() === "f") resetCamera();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    const nodes = elements.current.slice();
    const handlers = nodes.map((el, i) => {
      const zoom = (e: WheelEvent) => {
        e.preventDefault();
        setCameras((cs) =>
          cs.map((c, j) =>
            i === j
              ? {
                  ...c,
                  zoom: clamp(c.zoom * Math.exp(-0.0015 * e.deltaY), 0.2, 8),
                }
              : c,
          ),
        );
      };
      el?.addEventListener("wheel", zoom, { passive: false });
      return zoom;
    });
    return () =>
      nodes.forEach((el, i) => el?.removeEventListener("wheel", handlers[i]!));
  }, []);
  const drag = useRef<{
    id: number;
    slot: number;
    x: number;
    y: number;
    fit?: Fit;
    right: Vector3;
    up: Vector3;
    mode: Tool | "Pan" | "Orbit";
    axis?: "x" | "y" | "z";
    camera: (typeof cameras)[number];
  } | null>(null);
  function start(e: PointerEvent<HTMLDivElement>, i: number) {
    const axis = (e.target as HTMLElement).closest<HTMLElement>("[data-axis]")
      ?.dataset.axis as "x" | "y" | "z" | undefined;
    if (
      !scene.current ||
      !e.isPrimary ||
      (!axis && (e.target as HTMLElement).closest("button,select,option")) ||
      ![0, 1, 2].includes(e.button)
    )
      return;
    const p = panes()[i]!;
    const { cam, metres } = scene.current.frame(p, model);
    const mode =
      e.button !== 0
        ? "Pan"
        : p.projection === "orbit"
          ? "Orbit"
          : tool === "Move" && !axis
            ? "Pan"
            : tool;
    if (mode !== "Orbit" && mode !== "Pan" && !fit) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      id: e.pointerId,
      slot: i,
      x: e.clientX,
      y: e.clientY,
      fit,
      right: new Vector3()
        .setFromMatrixColumn(cam.matrixWorld, 0)
        .multiplyScalar(metres),
      up: new Vector3()
        .setFromMatrixColumn(cam.matrixWorld, 1)
        .multiplyScalar(metres),
      mode,
      axis,
      camera: cameras[i]!,
    };
  }
  function move(e: PointerEvent) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = (e.clientX - d.x) * (e.shiftKey ? 0.1 : 1),
      dy = (e.clientY - d.y) * (e.shiftKey ? 0.1 : 1);
    const delta = d.right.clone().multiplyScalar(dx).addScaledVector(d.up, -dy);
    if (d.mode === "Pan" || d.mode === "Orbit") {
      const next = { ...d.camera };
      if (d.mode === "Pan") next.target = d.camera.target.clone().sub(delta);
      else {
        next.azimuth -= dx * 0.01;
        next.elevation = clamp(next.elevation + dy * 0.01, -1.5, 1.5);
      }
      setCameras((cs) => cs.map((c, i) => (i === d.slot ? next : c)));
      return;
    }
    if (!d.fit) return;
    const next = { ...d.fit };
    const quant = (v: number, step: number, min: number, max: number) =>
      clamp(
        Number((snap ? Math.round(v / step) * step : v).toFixed(4)),
        min,
        max,
      );
    if (d.mode === "Move") {
      for (const k of ["x", "y", "z"] as const)
        if (!d.axis || d.axis === k)
          next[k] = quant(next[k] + delta[k], 0.01, -20, 20);
    } else if (d.mode === "Scale")
      next.scale = quant(
        next.scale * Math.exp((dx - dy) / 180),
        0.01,
        0.01,
        100,
      );
    else {
      const p = panes()[d.slot]!.projection;
      const k = p === "side" ? "pitch" : p === "front" ? "roll" : "yaw";
      next[k] = quant(next[k] + dx * 0.5, 5, -360, 360);
    }
    update(next);
  }
  return (
    <section className="fit-editor" aria-label="Alignment viewport">
      <div className="fit-tools">
        <div className="fit-toolset">
          {tools.map((t, i) => (
            <button
              type="button"
              key={t}
              aria-pressed={t === tool}
              onClick={() => setTool(t)}
            >
              {["↔", "⟳", "⤢"][i]} {t} <kbd>{"WER"[i]}</kbd>
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-pressed={snap}
          onClick={() => setSnap(!snap)}
        >
          Snap
        </button>
        <button
          type="button"
          aria-label="Fit all views"
          title="Fit all views (F)"
          onClick={resetCamera}
        >
          ⊡
        </button>
        <label>
          Opacity{" "}
          <input
            type="range"
            min="5"
            max="100"
            value={display.opacity}
            onChange={(e) =>
              setDisplay({ ...display, opacity: +e.target.value })
            }
          />
          {display.opacity}%
        </label>
        <details>
          <summary>View ▾</summary>
          <div>
            {(["drivetrain", "grid", "wireframe"] as const).map((k, i) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={display[k]}
                  onChange={() => setDisplay({ ...display, [k]: !display[k] })}
                />
                {
                  ["Drivetrain overlay", "Grid & centerline", "Wireframe body"][
                    i
                  ]
                }
              </label>
            ))}
            <label>
              <input
                type="checkbox"
                checked={dimensions}
                onChange={() => setDimensions(!dimensions)}
              />
              Axle dimensions
            </label>
          </div>
        </details>
        <small>{solo === null ? "3 views" : "1 view"}</small>
      </div>
      <div className={"fit-panes" + (solo !== null ? " solo" : "")}>
        <canvas ref={canvas} aria-label="Car model alignment scene" />
        {views.map((v, i) => {
          const p = i === 0 ? projection : v;
          const axes =
            p === "top" ? ["x", "z"] : p === "front" ? ["z", "y"] : ["x", "y"];
          return (
            <div
              key={v}
              hidden={solo !== null && solo !== i}
              ref={(el) => {
                elements.current[i] = el;
              }}
              role="group"
              aria-label={p === "orbit" ? "3D orbit" : labels[p]}
              className="fit-pane"
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => start(e, i)}
              onPointerMove={move}
              onLostPointerCapture={() => {
                drag.current = null;
              }}
            >
              <div className="fit-viewhead">
                {i === 0 ? (
                  <select
                    aria-label="Main camera"
                    value={projection}
                    onChange={(e) =>
                      setProjection(e.target.value as Projection)
                    }
                  >
                    {views.map((k) => (
                      <option key={k} value={k}>
                        {labels[k]}
                      </option>
                    ))}
                    <option value="orbit">3D orbit</option>
                  </select>
                ) : (
                  <b>{labels[v]}</b>
                )}
                <small>{p === "orbit" ? "Perspective" : "Orthographic"}</small>
                <button
                  type="button"
                  aria-label={
                    (solo === i ? "Restore" : "Maximize") +
                    " " +
                    v +
                    " viewport"
                  }
                  onClick={() => setSolo(solo === i ? null : i)}
                >
                  ⛶
                </button>
              </div>
              {fit && tool === "Move" && p !== "orbit" && (
                <div className="fit-axis">
                  {axes.map((axis) => (
                    <span
                      key={axis}
                      data-axis={axis}
                      title={"Drag along " + axis.toUpperCase()}
                    >
                      {axis.toUpperCase()}
                    </span>
                  ))}
                </div>
              )}
              <div className="fit-viewfoot">
                <span>
                  {i === 0
                    ? p === "orbit"
                      ? "Drag to orbit"
                      : tool === "Move"
                        ? "Drag to pan · Drag an axis to move"
                        : `Drag to ${tool.toLowerCase()} body`
                    : dimensions
                      ? i === 1
                        ? `Wheelbase ${(model.halfWheelbase * 2).toFixed(3)} m`
                        : `Front outside width ${(model.halfFrontTrack * 2 + (model.frontTireWidth ?? 0.3)).toFixed(3)} m`
                      : ""}
                </span>
                <span>{Math.round(cameras[i]!.zoom * 100)}%</span>
              </div>
            </div>
          );
        })}
        {failed && (
          <p className="fit-failure" role="alert">
            {errorLabel}
          </p>
        )}
      </div>
      <div className="fit-legend">
        <span>Car body</span>
        <span>Fixed drivetrain</span>
        <span>Centerline</span>
        <small>Scroll to zoom · Right-drag to pan</small>
      </div>
    </section>
  );
}
