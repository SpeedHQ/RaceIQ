import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { useTracksCatalogueHost } from "../host";
import { RoadChartLayer } from "./RoadChartLayer";
import { parseFreeRoamMarkers, type FreeRoamMarker } from "./free-roam/markers";

/** `roads` draws an AC EVO free-roam road network with town labels. */
type TrackMapLayers = "centerline" | "debug" | "roads";

/** Map point in the SVG's coordinate space to a position in the unzoomed map, in CSS pixels. */
export type MapProjection = (x: number, y: number) => { left: number; top: number };

interface InlineTrackMapProps {
  src: string;
  alt: string;
  className?: string;
  layers?: TrackMapLayers;
  /** Pan, zoom and town focus. Defaults to every layer set except the static centerline. */
  interactive?: boolean;
  /** Aerial photo endpoint drawn under the `roads` layer; it takes the SVG's world bounds as `minX`, `minZ`, `maxX`, `maxZ`. */
  satellite?: string;
  /** Road chart endpoint drawn over the `satellite` photo; its tiles replace the SVG's road lines once loaded. */
  roadChart?: string;
  /** Receives the free-roam markers the `roads` SVG carries; the map itself does not draw them. */
  onMarkers?: (markers: FreeRoamMarker[]) => void;
  /** Extra content pinned to map coordinates; it pans and zooms with the map. */
  overlay?: (project: MapProjection, zoom: number) => ReactNode;
  /**
   * Centre on a map point and zoom in, or fit a bounding box (map coordinates) to the view.
   * A new `nonce` repeats the move for the same target.
   */
  focus?: ({ x: number; y: number } | { bounds: { minX: number; minY: number; maxX: number; maxY: number } }) & { nonce: number } | null;
}

const ROAD_STROKE_PX = 1.25;
/** Over aerial photos roads are drawn bright inside a wider dark casing so they read on any terrain. */
const ROAD_CASING_PX = 3.5;
const TOWN_FONT_PX = { major: 13, minor: 11 };
const TOWN_FOCUS_ZOOM = 6;
/** Share of the view a fitted bounding box fills, leaving margin for badges. */
const FIT_FILL = 0.85;
const CLICK_SLOP_PX = 4;

/** Town labels need zoom to read, so static thumbnails keep only the roads. Markers leave the SVG for the overlay. */
function renderRoadSvg(root: Element, towns: boolean): void {
  root.querySelectorAll("*").forEach((element) => {
    const classes = element.getAttribute("class")?.split(/\s+/) ?? [];
    if (!classes.includes("road") && !(towns && classes.includes("town"))) element.remove();
  });
  root.querySelectorAll<SVGPathElement>("path.road").forEach((road) => {
    road.setAttribute("fill", "none");
    road.setAttribute("stroke", "var(--track-outline)");
    road.setAttribute("stroke-linecap", "round");
    road.setAttribute("stroke-linejoin", "round");
  });
  root.querySelectorAll<SVGTextElement>("text.town").forEach((town) => {
    town.setAttribute("fill", "currentColor");
    town.setAttribute("text-anchor", "middle");
    town.setAttribute("dominant-baseline", "middle");
    town.setAttribute("font-weight", town.dataset.rank === "2" ? "600" : "500");
    town.setAttribute("paint-order", "stroke");
    town.setAttribute("stroke", "var(--color-app-bg, transparent)");
    town.setAttribute("style", "cursor:pointer");
  });
}

function circuitStroke(classes: string[]): string {
  if (classes.includes("center-line")) return "var(--track-outline)";
  if (classes.includes("racing-line")) return "var(--track-racing-line)";
  if (classes.includes("pit-lane")) return "var(--track-pit-lane)";
  if (classes.includes("start-finish")) return "var(--track-start)";
  return classes.includes("left") ? "var(--track-boundary-left)" : "var(--track-boundary-right)";
}

function circuitStrokeWidth(classes: string[]): string {
  if (classes.includes("racing-line") || classes.includes("center-line")) return "2.5";
  if (classes.includes("start-finish")) return "3";
  return classes.includes("pit-lane") ? "2" : "1.5";
}

const DEBUG_GEOMETRY_CLASSES = ["track-limit", "pit-lane", "start-finish", "pit", "garage"];

function isCircuitGeometryVisible(element: Element, layers: Exclude<TrackMapLayers, "roads">): boolean {
  const classes = element.getAttribute("class")?.split(/\s+/) ?? [];
  const path = element.tagName.toLowerCase() === "path";
  if (layers === "centerline") return path && classes.includes("center-line");
  return (path && classes.includes("racing-line")) || DEBUG_GEOMETRY_CLASSES.some((name) => classes.includes(name));
}

function renderCircuitSvg(root: Element, parsed: Document, layers: Exclude<TrackMapLayers, "roads">): void {
  root.querySelectorAll("*").forEach((element) => {
    if (!isCircuitGeometryVisible(element, layers)) element.remove();
  });

  root.querySelectorAll<SVGElement>(".center-line, .racing-line, .track-limit, .pit-lane, .start-finish").forEach((element) => {
    const classes = element.getAttribute("class")?.split(/\s+/) ?? [];
    element.removeAttribute("style");
    element.setAttribute("fill", "none");
    element.setAttribute("stroke", circuitStroke(classes));
    element.setAttribute("stroke-width", circuitStrokeWidth(classes));
    element.setAttribute("stroke-linecap", "round");
    element.setAttribute("stroke-linejoin", "round");
  });

  root.querySelectorAll<SVGCircleElement>("circle.pit, circle.garage").forEach((circle) => {
    const classes = circle.getAttribute("class")?.split(/\s+/) ?? [];
    circle.setAttribute("fill", classes.includes("pit") ? "var(--status-info)" : "var(--status-warning)");
    circle.setAttribute("stroke", "none");
    circle.setAttribute("r", "1.5");
  });

  // LMU exports native world X/Z with +Z down-screen; flip Z so the map reads the right way up.
  const mirrored = parsed.createElementNS("http://www.w3.org/2000/svg", "g");
  mirrored.setAttribute("transform", "scale(1 -1)");
  while (root.firstChild) mirrored.appendChild(root.firstChild);
  root.appendChild(mirrored);
}

/** Brighten the roads and put a dark casing under them; call after the aerial photo is added. */
function emphasizeRoads(root: Element): void {
  root.querySelectorAll("path.road").forEach((road) => {
    const casing = road.cloneNode() as Element;
    casing.setAttribute("class", "road road-casing");
    casing.setAttribute("stroke", "#020617");
    casing.setAttribute("stroke-opacity", "0.7");
    road.setAttribute("stroke", "#fde047");
    road.before(casing);
  });
}

/** Draw the aerial photo of the SVG's whole viewBox beneath everything else. */
function addSatellite(root: Element, parsed: Document, endpoint: string): void {
  const [x, y, width, height] = (root.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  if (![x, y, width, height].every(Number.isFinite) || !width || !height) return;
  const query = new URLSearchParams({ minX: String(x), minZ: String(y), maxX: String(x! + width!), maxZ: String(y! + height!) });
  const image = parsed.createElementNS("http://www.w3.org/2000/svg", "image");
  image.setAttribute("href", `${endpoint}&${query}`);
  image.setAttribute("x", String(x));
  image.setAttribute("y", String(y));
  image.setAttribute("width", String(width));
  image.setAttribute("height", String(height));
  image.setAttribute("preserveAspectRatio", "none");
  root.insertBefore(image, root.firstChild);
}

function renderTrackSvg(svg: string, layers: TrackMapLayers, interactive: boolean, satellite?: string): { svg: string; markers: FreeRoamMarker[] } {
  const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = parsed.documentElement;
  if (root.querySelector("parsererror")) return { svg: "", markers: [] };
  const markers = layers === "roads" ? parseFreeRoamMarkers(root) : [];
  // AC EVO free-roam maps are already north-up (+X east, +Z south), so they are not mirrored.
  if (layers === "roads") {
    renderRoadSvg(root, interactive);
    if (satellite) {
      addSatellite(root, parsed, satellite);
      emphasizeRoads(root);
    }
  }
  else renderCircuitSvg(root, parsed, layers);

  root.setAttribute("width", "100%");
  root.setAttribute("height", "100%");
  root.setAttribute("style", "display:block;width:100%;height:100%");
  root.setAttribute("aria-hidden", "true");
  return { svg: new XMLSerializer().serializeToString(root), markers };
}

/** SVG viewBox and the unzoomed layer size, for mapping SVG coordinates to pixels. */
interface MapFrame { x: number; y: number; width: number; height: number; layerWidth: number; layerHeight: number }
interface Pan { x: number; y: number }
interface MapView { zoom: number; pan: Pan }
interface DragState { pointerId: number; x: number; y: number; panX: number; panY: number; town: Element | null; moved: boolean }

/** The SVG keeps its default `xMidYMid meet` fit: one scale, centred on the spare axis. */
function projectInFrame(frame: MapFrame | null, x: number, y: number): { left: number; top: number } {
  if (!frame) return { left: 0, top: 0 };
  const scale = Math.min(frame.layerWidth / frame.width, frame.layerHeight / frame.height);
  return {
    left: (frame.layerWidth - frame.width * scale) / 2 + (x - frame.x) * scale,
    top: (frame.layerHeight - frame.height * scale) / 2 + (y - frame.y) * scale,
  };
}

/** The rendered geometry's bounding box plus padding, or null while it has no extent. */
function paddedViewBox(root: SVGSVGElement, layers: TrackMapLayers): Omit<MapFrame, "layerWidth" | "layerHeight"> | null {
  const { x, y, width, height } = root.getBBox();
  if (width <= 0 || height <= 0) return null;
  const padding = layers === "roads" ? Math.max(width, height) * 0.01 : 2.5;
  return { x: x - padding, y: y - padding, width: width + padding * 2, height: height + padding * 2 };
}

/** Pan that puts the projected point at the layer's centre at the given zoom. */
function centerPan(frame: MapFrame, left: number, top: number, zoom: number): Pan {
  return { x: -(left - frame.layerWidth / 2) * zoom, y: -(top - frame.layerHeight / 2) * zoom };
}

function fitBoundsView(frame: MapFrame, from: { left: number; top: number }, to: { left: number; top: number }, maxZoom: number): MapView {
  const zoom = Math.min(
    Math.max(Math.min(frame.layerWidth / Math.max(to.left - from.left, 1), frame.layerHeight / Math.max(to.top - from.top, 1)) * FIT_FILL, 1),
    maxZoom,
  );
  return { zoom, pan: centerPan(frame, (from.left + to.left) / 2, (from.top + to.top) / 2, zoom) };
}

/** Zoom about the cursor; null when the wheel step would not change the zoom. */
function wheelView(event: { deltaY: number; clientX: number; clientY: number }, rect: DOMRect, view: MapView, maxZoom: number): MapView | null {
  const nextZoom = Math.min(Math.max(view.zoom * 0.999 ** event.deltaY, 0.5), maxZoom);
  if (Math.abs(nextZoom - view.zoom) < 0.001) return null;
  const x = event.clientX - rect.left - rect.width / 2;
  const y = event.clientY - rect.top - rect.height / 2;
  const ratio = nextZoom / view.zoom;
  return { zoom: nextZoom, pan: { x: x - (x - view.pan.x) * ratio, y: y - (y - view.pan.y) * ratio } };
}

/** Road maps span kilometres of SVG units: keep strokes and town labels a constant screen size at every zoom. */
function keepRoadsConstantSize(container: HTMLDivElement | null, zoom: number): void {
  const root = container?.querySelector("svg");
  const box = root?.viewBox.baseVal;
  if (!container || !root || !box?.width || !container.clientWidth || !container.clientHeight) return;
  const unitsPerPx = Math.max(box.width / container.clientWidth, box.height / container.clientHeight) / zoom;
  root.querySelectorAll("path.road").forEach((road) => road.setAttribute("stroke-width", String((road.classList.contains("road-casing") ? ROAD_CASING_PX : ROAD_STROKE_PX) * unitsPerPx)));
  root.querySelectorAll<SVGTextElement>("text.town").forEach((town) => {
    town.setAttribute("font-size", String((town.dataset.rank === "2" ? TOWN_FONT_PX.major : TOWN_FONT_PX.minor) * unitsPerPx));
    town.setAttribute("stroke-width", String(3 * unitsPerPx));
  });
}

function beginDrag(event: ReactPointerEvent<HTMLDivElement>, layers: TrackMapLayers, pan: Pan): DragState | null {
  if (event.button !== 0 || (event.target as Element).closest("[data-map-controls]")) return null;
  // No capture yet: a press that never moves stays a click on the marker or town under it.
  event.preventDefault();
  const town = layers === "roads" ? (event.target as Element).closest("text.town") : null;
  return { pointerId: event.pointerId, x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y, town, moved: false };
}

/** The pan for this move, or null while the press is still within click slop. */
function dragPan(drag: DragState, event: ReactPointerEvent<HTMLDivElement>): Pan | null {
  if (!drag.moved) {
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < CLICK_SLOP_PX) return null;
    drag.moved = true;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  return { x: drag.panX + event.clientX - drag.x, y: drag.panY + event.clientY - drag.y };
}

function endDrag(drag: DragState, event: ReactPointerEvent<HTMLDivElement>, focusPoint: (x: number, y: number) => void): void {
  if (drag.moved) {
    event.currentTarget.releasePointerCapture(event.pointerId);
  } else if (drag.town) {
    focusPoint(Number(drag.town.getAttribute("x")), Number(drag.town.getAttribute("y")));
  }
}

/** Pointer handlers for panning the map; a press that never moves stays a click on the town under it. */
function useMapDrag(layers: TrackMapLayers, pan: Pan, setPan: (pan: Pan) => void, focusPoint: (x: number, y: number) => void) {
  const dragging = useRef<DragState | null>(null);
  return {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      const next = beginDrag(event, layers, pan);
      if (next) dragging.current = next;
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      const current = dragging.current;
      if (current?.pointerId !== event.pointerId) return;
      const nextPan = dragPan(current, event);
      if (nextPan) setPan(nextPan);
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => {
      const current = dragging.current;
      if (current?.pointerId !== event.pointerId) return;
      dragging.current = null;
      endDrag(current, event, focusPoint);
    },
    onPointerCancel: () => {
      dragging.current = null;
    },
  };
}

/** One zoom-button step. Road maps zoom geometrically around the view centre; circuit maps keep fixed steps. */
function steppedView(view: MapView, direction: 1 | -1, layers: TrackMapLayers, maxZoom: number): MapView {
  const roads = layers === "roads";
  const zoom = Math.min(Math.max(roads ? view.zoom * 1.5 ** direction : view.zoom + 0.25 * direction, 0.5), maxZoom);
  if (!roads) return { zoom, pan: view.pan };
  return { zoom, pan: { x: (view.pan.x * zoom) / view.zoom, y: (view.pan.y * zoom) / view.zoom } };
}

/** Fetch and render the map SVG; `onDone` gets null on failure. Returns the cancel function. */
function fetchTrackSvg(src: string, layers: TrackMapLayers, interactive: boolean, satellite: string | undefined, onDone: (rendered: { svg: string; markers: FreeRoamMarker[] } | null) => void): () => void {
  let cancelled = false;
  void fetch(src)
    .then((response) => (response.ok ? response.text() : Promise.reject(new Error(`HTTP ${response.status}`))))
    .then((text) => {
      if (!cancelled) onDone(renderTrackSvg(text, layers, interactive, satellite));
    })
    .catch(() => {
      if (!cancelled) onDone(null);
    });
  return () => {
    cancelled = true;
  };
}

const ZOOM_BUTTON_CLASS = "flex h-7 items-center justify-center rounded border border-app-border-input bg-app-surface-alt/80 text-app-text-secondary hover:text-app-text";

function MapZoomControls({ zoom, pan, onStep, onReset }: { zoom: number; pan: Pan; onStep: (direction: 1 | -1) => void; onReset: () => void }) {
  const { Button, m } = useTracksCatalogueHost();
  return (
    <div className="absolute right-2 top-2 flex flex-col gap-1" data-map-controls>
      <Button type="button" aria-label={m.track_map_zoom_in()} onClick={() => onStep(1)} className={`${ZOOM_BUTTON_CLASS} w-7 text-app-body`}>
        +
      </Button>
      <Button type="button" aria-label={m.track_map_zoom_out()} onClick={() => onStep(-1)} className={`${ZOOM_BUTTON_CLASS} w-7 text-app-body`}>
        -
      </Button>
      {(zoom !== 1 || pan.x !== 0 || pan.y !== 0) && (
        <Button type="button" aria-label={m.track_map_reset_view()} onClick={onReset} className={`${ZOOM_BUTTON_CLASS} min-w-7 px-1 text-app-micro`}>
          {zoom.toFixed(1)}x
        </Button>
      )}
    </div>
  );
}

function LegendItem({ swatch, label }: { swatch: string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className={swatch} />
      {label}
    </span>
  );
}

function MapLegend({ layers }: { layers: TrackMapLayers }) {
  const { m } = useTracksCatalogueHost();
  return (
    <div className="pointer-events-none absolute bottom-2 left-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded bg-app-surface/80 px-2 py-1 font-mono text-app-micro text-app-text-dim backdrop-blur-sm">
      {layers === "roads" ? (
        <>
          <LegendItem swatch="w-3 border-t-2 border-(--track-outline)" label={m.track_map_roads()} />
          <span>{m.track_map_town_hint()}</span>
        </>
      ) : (
        <>
          <LegendItem swatch="w-3 border-t-2 border-(--track-racing-line)" label={m.track_map_racing_line()} />
          <LegendItem swatch="w-3 border-t-2 border-(--track-boundary-left)" label={m.track_map_left_edge()} />
          <LegendItem swatch="w-3 border-t-2 border-(--track-boundary-right)" label={m.track_map_right_edge()} />
          <LegendItem swatch="w-3 border-t-2 border-(--track-pit-lane)" label={m.track_map_pit_lane()} />
          <LegendItem swatch="w-3 border-t-[3px] border-(--track-start)" label={m.track_map_start_finish()} />
          <LegendItem swatch="h-1.5 w-1.5 rounded-full bg-status-info" label={m.track_map_pit()} />
          <LegendItem swatch="h-1.5 w-1.5 rounded-full bg-status-warning" label={m.track_map_garage()} />
        </>
      )}
    </div>
  );
}

type MapFocus = NonNullable<InlineTrackMapProps["focus"]>;

/** Frame the rendered SVG and keep `setFrame` in step with the layer's size; returns the cleanup. */
function trackFrame(container: HTMLDivElement | null, layer: HTMLDivElement | null, layers: TrackMapLayers, setFrame: (frame: MapFrame) => void): (() => void) | undefined {
  const root = container?.querySelector("svg");
  if (!root) return;
  const box = paddedViewBox(root, layers);
  if (!box) return;
  root.setAttribute("viewBox", `${box.x} ${box.y} ${box.width} ${box.height}`);
  if (!layer) return;
  const measure = () => setFrame({ ...box, layerWidth: layer.clientWidth, layerHeight: layer.clientHeight });
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(layer);
  return () => observer.disconnect();
}

function attachWheelZoom(container: HTMLDivElement, getView: () => MapView, maxZoom: number, apply: (view: MapView) => void): () => void {
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    const next = wheelView(event, container.getBoundingClientRect(), getView(), maxZoom);
    if (next) apply(next);
  };
  container.addEventListener("wheel", onWheel, { passive: false });
  return () => container.removeEventListener("wheel", onWheel);
}

function applyFocus(focus: MapFocus, api: { focusPoint: (x: number, y: number) => void; fitBounds: (bounds: { minX: number; minY: number; maxX: number; maxY: number }) => void }): void {
  if ("bounds" in focus) api.fitBounds(focus.bounds);
  else api.focusPoint(focus.x, focus.y);
}

/** Fetches the map SVG; null until it has rendered, and again if it fails. */
function useTrackSvg(src: string, layers: TrackMapLayers, interactive: boolean, satellite: string | undefined, onMarkers: InlineTrackMapProps["onMarkers"]): string | null {
  const [svg, setSvg] = useState<string | null>(null);
  const onMarkersRef = useRef(onMarkers);
  onMarkersRef.current = onMarkers;
  useEffect(
    () =>
      fetchTrackSvg(src, layers, interactive, satellite, (rendered) => {
        setSvg(rendered?.svg ?? null);
        if (rendered) onMarkersRef.current?.(rendered.markers);
      }),
    [src, layers, interactive, satellite],
  );
  return svg;
}

/** Exported viewports ignore the Z flip and the layer filter; frame the rendered geometry. */
function useMapFrame(containerRef: RefObject<HTMLDivElement | null>, layerRef: RefObject<HTMLDivElement | null>, layers: TrackMapLayers, svg: string | null): MapFrame | null {
  const [frame, setFrame] = useState<MapFrame | null>(null);
  useLayoutEffect(() => trackFrame(containerRef.current, layerRef.current, layers, setFrame), [layers, svg]);
  return frame;
}

/** Zoom, pan and the moves that set them: reset, centre on a point, fit a box, and follow the `focus` prop. */
interface MapCamera {
  zoom: number;
  pan: Pan;
  setZoom: (zoom: number) => void;
  setPan: (pan: Pan) => void;
  zoomRef: RefObject<number>;
  panRef: RefObject<Pan>;
  project: MapProjection;
  focusPoint: (x: number, y: number) => void;
  reset: () => void;
}

function useMapCamera(frame: MapFrame | null, maxZoom: number, focus: InlineTrackMapProps["focus"]): MapCamera {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Pan>({ x: 0, y: 0 });
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  zoomRef.current = zoom;
  panRef.current = pan;

  // The SVG keeps its default `xMidYMid meet` fit: one scale, centred on the spare axis.
  const project: MapProjection = (x, y) => projectInFrame(frame, x, y);
  const projectRef = useRef(project);
  projectRef.current = project;

  const reset = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  /** Centre a map point and zoom in on it. */
  const focusPoint = (x: number, y: number) => {
    const current = frame && projectRef.current(x, y);
    if (!frame || !current) return;
    const nextZoom = Math.max(zoomRef.current, TOWN_FOCUS_ZOOM);
    setZoom(nextZoom);
    setPan(centerPan(frame, current.left, current.top, nextZoom));
  };
  /** Zoom so a map bounding box fills the view, centred. */
  const fitBounds = ({ minX, minY, maxX, maxY }: { minX: number; minY: number; maxX: number; maxY: number }) => {
    if (!frame) return;
    const next = fitBoundsView(frame, projectRef.current(minX, minY), projectRef.current(maxX, maxY), maxZoom);
    setZoom(next.zoom);
    setPan(next.pan);
  };
  const focusRef = useRef({ focusPoint, fitBounds });
  focusRef.current = { focusPoint, fitBounds };
  const frameReady = frame !== null;
  useEffect(() => {
    if (focus && frameReady) applyFocus(focus, focusRef.current);
  }, [focus, frameReady]);

  return { zoom, pan, setZoom, setPan, zoomRef, panRef, project, focusPoint, reset };
}

/** Road maps keep strokes and town labels a constant screen size at every zoom, and hide the SVG's road lines once the chart carries them. */
function useRoadDisplay(containerRef: RefObject<HTMLDivElement | null>, layers: TrackMapLayers, svg: string | null, zoom: number, chartReady: boolean): void {
  useLayoutEffect(() => {
    if (layers === "roads") keepRoadsConstantSize(containerRef.current, zoom);
  }, [layers, svg, zoom]);

  // The chart carries every road; the SVG's own lines only stand in until it is available.
  useLayoutEffect(() => {
    containerRef.current?.querySelectorAll<SVGPathElement>("path.road").forEach((road) => road.setAttribute("display", chartReady ? "none" : "inline"));
  }, [chartReady, svg]);
}

function useWheelZoom(containerRef: RefObject<HTMLDivElement | null>, interactive: boolean, maxZoom: number, svg: string | null, camera: MapCamera): void {
  const { zoomRef, panRef, setZoom, setPan } = camera;
  useEffect(() => {
    if (!interactive || !containerRef.current) return;
    return attachWheelZoom(containerRef.current, () => ({ zoom: zoomRef.current, pan: panRef.current }), maxZoom, (next) => {
      setZoom(next.zoom);
      setPan(next.pan);
    });
  }, [interactive, maxZoom, svg]);
}

interface InteractiveMapProps {
  containerRef: RefObject<HTMLDivElement | null>;
  layerRef: RefObject<HTMLDivElement | null>;
  className?: string;
  alt: string;
  layers: TrackMapLayers;
  svg: string;
  maxZoom: number;
  camera: MapCamera;
  frame: MapFrame | null;
  roadChart?: string;
  overlay?: InlineTrackMapProps["overlay"];
  onChartReady: (ready: boolean) => void;
}

function InteractiveMap({ containerRef, layerRef, className, alt, layers, svg, maxZoom, camera, frame, roadChart, overlay, onChartReady }: InteractiveMapProps) {
  const { zoom, pan, setZoom, setPan, project, focusPoint, reset } = camera;
  const drag = useMapDrag(layers, pan, setPan, focusPoint);

  // Road maps zoom geometrically around the view centre; circuit maps keep their fixed steps.
  const stepZoom = (direction: 1 | -1) => {
    const next = steppedView({ zoom, pan }, direction, layers, maxZoom);
    setPan(next.pan);
    setZoom(next.zoom);
  };

  return (
    <div
      ref={containerRef}
      className={`${className ?? ""} relative select-none overflow-hidden touch-none cursor-grab text-app-text-secondary active:cursor-grabbing`}
      data-track-map-layers={layers}
      // The SVG and its labels are content, not draggable images or selectable text.
      onDragStart={(event) => event.preventDefault()}
      onPointerDown={drag.onPointerDown}
      onPointerMove={drag.onPointerMove}
      onPointerUp={drag.onPointerUp}
      onPointerCancel={drag.onPointerCancel}
    >
      <div
        ref={layerRef}
        className="relative h-full w-full"
        data-map-layer
        style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: "center" }}
      >
        <div className="h-full w-full" role="img" aria-label={alt} dangerouslySetInnerHTML={{ __html: svg }} />
        {frame && roadChart && <RoadChartLayer endpoint={roadChart} frame={frame} project={project} zoom={zoom} pan={pan} onReady={onChartReady} />}
        {frame && overlay?.(project, zoom)}
      </div>
      <MapZoomControls zoom={zoom} pan={pan} onStep={stepZoom} onReset={reset} />
      <MapLegend layers={layers} />
    </div>
  );
}

/** Everything the map keeps between renders: the fetched SVG, its frame, the camera, and the road/wheel effects. */
function useInlineMapState(
  props: { src: string; layers: TrackMapLayers; interactive: boolean; satellite?: string; onMarkers?: InlineTrackMapProps["onMarkers"]; focus: InlineTrackMapProps["focus"]; maxZoom: number },
  containerRef: RefObject<HTMLDivElement | null>,
  layerRef: RefObject<HTMLDivElement | null>,
) {
  const { src, layers, interactive, satellite, onMarkers, focus, maxZoom } = props;
  const [chartReady, setChartReady] = useState(false);
  const svg = useTrackSvg(src, layers, interactive, satellite, onMarkers);
  const frame = useMapFrame(containerRef, layerRef, layers, svg);
  const camera = useMapCamera(frame, maxZoom, focus);
  const resetView = camera.reset;
  useEffect(resetView, [resetView, src, layers, interactive, satellite]);
  useRoadDisplay(containerRef, layers, svg, camera.zoom, chartReady);
  useWheelZoom(containerRef, interactive, maxZoom, svg, camera);
  return { svg, frame, camera, setChartReady };
}

export function InlineTrackMap({ src, alt, className, layers = "centerline", interactive = layers !== "centerline", onMarkers, overlay, focus, satellite, roadChart }: InlineTrackMapProps) {
  const { m } = useTracksCatalogueHost();
  const containerRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const maxZoom = layers === "roads" ? 32 : 8;
  const { svg, frame, camera, setChartReady } = useInlineMapState({ src, layers, interactive, satellite, onMarkers, focus, maxZoom }, containerRef, layerRef);

  if (!svg) return <div className={className} aria-label={`${alt} ${m.track_map_loading()}`} />;
  if (!interactive) {
    return <div ref={containerRef} className={`${className ?? ""} text-app-text-secondary`} role="img" aria-label={alt} data-track-map-layers={layers} dangerouslySetInnerHTML={{ __html: svg }} />;
  }
  return (
    <InteractiveMap
      containerRef={containerRef}
      layerRef={layerRef}
      className={className}
      alt={alt}
      layers={layers}
      svg={svg}
      maxZoom={maxZoom}
      camera={camera}
      frame={frame}
      roadChart={roadChart}
      overlay={overlay}
      onChartReady={setChartReady}
    />
  );
}
