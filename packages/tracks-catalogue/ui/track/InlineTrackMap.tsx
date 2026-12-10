import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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

function renderCircuitSvg(root: Element, parsed: Document, layers: Exclude<TrackMapLayers, "roads">): void {
  root.querySelectorAll("*").forEach((element) => {
    const classes = element.getAttribute("class")?.split(/\s+/) ?? [];
    const path = element.tagName.toLowerCase() === "path";
    const centerline = path && classes.includes("center-line");
    const debugGeometry =
      (path && classes.includes("racing-line")) ||
      classes.includes("track-limit") ||
      classes.includes("pit-lane") ||
      classes.includes("start-finish") ||
      classes.includes("pit") ||
      classes.includes("garage");
    const visible = layers === "centerline" ? centerline : debugGeometry;
    if (!visible) element.remove();
  });

  root.querySelectorAll<SVGElement>(".center-line, .racing-line, .track-limit, .pit-lane, .start-finish").forEach((element) => {
    const classes = element.getAttribute("class")?.split(/\s+/) ?? [];
    const stroke = classes.includes("center-line")
      ? "var(--track-outline)"
      : classes.includes("racing-line")
        ? "var(--track-racing-line)"
        : classes.includes("pit-lane")
          ? "var(--track-pit-lane)"
          : classes.includes("start-finish")
            ? "var(--track-start)"
            : classes.includes("left")
              ? "var(--track-boundary-left)"
              : "var(--track-boundary-right)";
    element.removeAttribute("style");
    element.setAttribute("fill", "none");
    element.setAttribute("stroke", stroke);
    element.setAttribute("stroke-width", classes.includes("racing-line") || classes.includes("center-line") ? "2.5" : classes.includes("start-finish") ? "3" : classes.includes("pit-lane") ? "2" : "1.5");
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

export function InlineTrackMap({ src, alt, className, layers = "centerline", interactive = layers !== "centerline", onMarkers, overlay, focus, satellite, roadChart }: InlineTrackMapProps) {
  const { Button, m } = useTracksCatalogueHost();
  const [svg, setSvg] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [chartReady, setChartReady] = useState(false);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  /** SVG viewBox and the unzoomed layer size, for mapping SVG coordinates to pixels. */
  const [frame, setFrame] = useState<{ x: number; y: number; width: number; height: number; layerWidth: number; layerHeight: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const onMarkersRef = useRef(onMarkers);
  const dragging = useRef<{ pointerId: number; x: number; y: number; panX: number; panY: number; town: Element | null; moved: boolean } | null>(null);
  zoomRef.current = zoom;
  panRef.current = pan;
  onMarkersRef.current = onMarkers;
  const maxZoom = layers === "roads" ? 32 : 8;

  useEffect(() => {
    let cancelled = false;
    setZoom(1);
    setPan({ x: 0, y: 0 });
    void fetch(src)
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error(`HTTP ${response.status}`))))
      .then((text) => {
        if (cancelled) return;
        const rendered = renderTrackSvg(text, layers, interactive, satellite);
        setSvg(rendered.svg);
        onMarkersRef.current?.(rendered.markers);
      })
      .catch(() => {
        if (!cancelled) setSvg(null);
      });
    return () => {
      cancelled = true;
    };
  }, [src, layers, interactive, satellite]);

  // Exported viewports ignore the Z flip and the layer filter; frame the rendered geometry.
  useLayoutEffect(() => {
    const root = containerRef.current?.querySelector("svg");
    if (!root) return;
    const { x, y, width, height } = root.getBBox();
    if (width <= 0 || height <= 0) return;
    const padding = layers === "roads" ? Math.max(width, height) * 0.01 : 2.5;
    root.setAttribute("viewBox", `${x - padding} ${y - padding} ${width + padding * 2} ${height + padding * 2}`);
    const layer = layerRef.current;
    if (!layer) return;
    const measure = () => setFrame({ x: x - padding, y: y - padding, width: width + padding * 2, height: height + padding * 2, layerWidth: layer.clientWidth, layerHeight: layer.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layer);
    return () => observer.disconnect();
  }, [layers, svg]);

  // The SVG keeps its default `xMidYMid meet` fit: one scale, centred on the spare axis.
  const project: MapProjection = (x, y) => {
    if (!frame) return { left: 0, top: 0 };
    const scale = Math.min(frame.layerWidth / frame.width, frame.layerHeight / frame.height);
    return {
      left: (frame.layerWidth - frame.width * scale) / 2 + (x - frame.x) * scale,
      top: (frame.layerHeight - frame.height * scale) / 2 + (y - frame.y) * scale,
    };
  };
  const projectRef = useRef(project);
  projectRef.current = project;

  /** Centre a map point and zoom in on it. */
  const focusPoint = (x: number, y: number) => {
    const current = frame && projectRef.current(x, y);
    if (!current) return;
    const nextZoom = Math.max(zoomRef.current, TOWN_FOCUS_ZOOM);
    setZoom(nextZoom);
    setPan({ x: -(current.left - frame.layerWidth / 2) * nextZoom, y: -(current.top - frame.layerHeight / 2) * nextZoom });
  };
  /** Zoom so a map bounding box fills the view, centred. */
  const fitBounds = ({ minX, minY, maxX, maxY }: { minX: number; minY: number; maxX: number; maxY: number }) => {
    if (!frame) return;
    const from = projectRef.current(minX, minY);
    const to = projectRef.current(maxX, maxY);
    const nextZoom = Math.min(
      Math.max(Math.min(frame.layerWidth / Math.max(to.left - from.left, 1), frame.layerHeight / Math.max(to.top - from.top, 1)) * FIT_FILL, 1),
      maxZoom,
    );
    setZoom(nextZoom);
    setPan({
      x: -((from.left + to.left) / 2 - frame.layerWidth / 2) * nextZoom,
      y: -((from.top + to.top) / 2 - frame.layerHeight / 2) * nextZoom,
    });
  };
  const focusRef = useRef({ focusPoint, fitBounds });
  focusRef.current = { focusPoint, fitBounds };
  const frameReady = frame !== null;
  useEffect(() => {
    if (!focus || !frameReady) return;
    if ("bounds" in focus) focusRef.current.fitBounds(focus.bounds);
    else focusRef.current.focusPoint(focus.x, focus.y);
  }, [focus, frameReady]);

  // Road maps span kilometres of SVG units: keep strokes and town labels a constant screen size at every zoom.
  useLayoutEffect(() => {
    if (layers !== "roads") return;
    const container = containerRef.current;
    const root = container?.querySelector("svg");
    const box = root?.viewBox.baseVal;
    if (!container || !root || !box?.width || !container.clientWidth || !container.clientHeight) return;
    const unitsPerPx = Math.max(box.width / container.clientWidth, box.height / container.clientHeight) / zoom;
    root.querySelectorAll("path.road").forEach((road) => road.setAttribute("stroke-width", String((road.classList.contains("road-casing") ? ROAD_CASING_PX : ROAD_STROKE_PX) * unitsPerPx)));
    root.querySelectorAll<SVGTextElement>("text.town").forEach((town) => {
      town.setAttribute("font-size", String((town.dataset.rank === "2" ? TOWN_FONT_PX.major : TOWN_FONT_PX.minor) * unitsPerPx));
      town.setAttribute("stroke-width", String(3 * unitsPerPx));
    });
  }, [layers, svg, zoom]);

  // The chart carries every road; the SVG's own lines only stand in until it is available.
  useLayoutEffect(() => {
    containerRef.current?.querySelectorAll<SVGPathElement>("path.road").forEach((road) => road.setAttribute("display", chartReady ? "none" : "inline"));
  }, [chartReady, svg]);

  useEffect(() => {
    if (!interactive) return;
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const currentZoom = zoomRef.current;
      const nextZoom = Math.min(Math.max(currentZoom * 0.999 ** event.deltaY, 0.5), maxZoom);
      if (Math.abs(nextZoom - currentZoom) < 0.001) return;
      const rect = container.getBoundingClientRect();
      const x = event.clientX - rect.left - rect.width / 2;
      const y = event.clientY - rect.top - rect.height / 2;
      const ratio = nextZoom / currentZoom;
      setZoom(nextZoom);
      setPan({
        x: x - (x - panRef.current.x) * ratio,
        y: y - (y - panRef.current.y) * ratio,
      });
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [interactive, maxZoom, svg]);

  if (!svg) return <div className={className} aria-label={`${alt} ${m.track_map_loading()}`} />;
  if (!interactive) {
    return <div ref={containerRef} className={`${className ?? ""} text-app-text-secondary`} role="img" aria-label={alt} data-track-map-layers={layers} dangerouslySetInnerHTML={{ __html: svg }} />;
  }

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Road maps zoom geometrically around the view centre; circuit maps keep their fixed steps.
  const stepZoom = (direction: 1 | -1) => {
    const next = Math.min(Math.max(layers === "roads" ? zoom * 1.5 ** direction : zoom + 0.25 * direction, 0.5), maxZoom);
    if (layers === "roads") setPan({ x: (pan.x * next) / zoom, y: (pan.y * next) / zoom });
    setZoom(next);
  };

  return (
    <div
      ref={containerRef}
      className={`${className ?? ""} relative select-none overflow-hidden touch-none cursor-grab text-app-text-secondary active:cursor-grabbing`}
      data-track-map-layers={layers}
      // The SVG and its labels are content, not draggable images or selectable text.
      onDragStart={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.button !== 0 || (event.target as Element).closest("[data-map-controls]")) return;
        // No capture yet: a press that never moves stays a click on the marker or town under it.
        event.preventDefault();
        const town = layers === "roads" ? (event.target as Element).closest("text.town") : null;
        dragging.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y, town, moved: false };
      }}
      onPointerMove={(event) => {
        const drag = dragging.current;
        if (drag?.pointerId !== event.pointerId) return;
        if (!drag.moved) {
          if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < CLICK_SLOP_PX) return;
          drag.moved = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        setPan({ x: drag.panX + event.clientX - drag.x, y: drag.panY + event.clientY - drag.y });
      }}
      onPointerUp={(event) => {
        const drag = dragging.current;
        if (drag?.pointerId !== event.pointerId) return;
        dragging.current = null;
        if (drag.moved) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } else if (drag.town) {
          focusPoint(Number(drag.town.getAttribute("x")), Number(drag.town.getAttribute("y")));
        }
      }}
      onPointerCancel={() => {
        dragging.current = null;
      }}
    >
      <div
        ref={layerRef}
        className="relative h-full w-full"
        data-map-layer
        style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: "center" }}
      >
        <div className="h-full w-full" role="img" aria-label={alt} dangerouslySetInnerHTML={{ __html: svg }} />
        {frame && roadChart && <RoadChartLayer endpoint={roadChart} frame={frame} project={project} zoom={zoom} pan={pan} onReady={setChartReady} />}
        {frame && overlay?.(project, zoom)}
      </div>
      <div className="absolute right-2 top-2 flex flex-col gap-1" data-map-controls>
        <Button
          type="button"
          aria-label={m.track_map_zoom_in()}
          onClick={() => stepZoom(1)}
          className="flex h-7 w-7 items-center justify-center rounded border border-app-border-input bg-app-surface-alt/80 text-app-body text-app-text-secondary hover:text-app-text"
        >
          +
        </Button>
        <Button
          type="button"
          aria-label={m.track_map_zoom_out()}
          onClick={() => stepZoom(-1)}
          className="flex h-7 w-7 items-center justify-center rounded border border-app-border-input bg-app-surface-alt/80 text-app-body text-app-text-secondary hover:text-app-text"
        >
          -
        </Button>
        {(zoom !== 1 || pan.x !== 0 || pan.y !== 0) && (
          <Button
            type="button"
            aria-label={m.track_map_reset_view()}
            onClick={resetView}
            className="flex h-7 min-w-7 items-center justify-center rounded border border-app-border-input bg-app-surface-alt/80 px-1 text-app-micro text-app-text-secondary hover:text-app-text"
          >
            {zoom.toFixed(1)}x
          </Button>
        )}
      </div>
      <div className="pointer-events-none absolute bottom-2 left-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded bg-app-surface/80 px-2 py-1 font-mono text-app-micro text-app-text-dim backdrop-blur-sm">
        {layers === "roads" ? (
          <>
            <span className="flex items-center gap-1">
              <span className="w-3 border-t-2 border-(--track-outline)" />
              {m.track_map_roads()}
            </span>
            <span>{m.track_map_town_hint()}</span>
          </>
        ) : (
          <>
            <span className="flex items-center gap-1">
              <span className="w-3 border-t-2 border-(--track-racing-line)" />
              {m.track_map_racing_line()}
            </span>
            <span className="flex items-center gap-1">
              <span className="w-3 border-t-2 border-(--track-boundary-left)" />
              {m.track_map_left_edge()}
            </span>
            <span className="flex items-center gap-1">
              <span className="w-3 border-t-2 border-(--track-boundary-right)" />
              {m.track_map_right_edge()}
            </span>
            <span className="flex items-center gap-1">
              <span className="w-3 border-t-2 border-(--track-pit-lane)" />
              {m.track_map_pit_lane()}
            </span>
            <span className="flex items-center gap-1">
              <span className="w-3 border-t-[3px] border-(--track-start)" />
              {m.track_map_start_finish()}
            </span>
            <span className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-status-info" />
              {m.track_map_pit()}
            </span>
            <span className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-status-warning" />
              {m.track_map_garage()}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
