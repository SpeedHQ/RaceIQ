import { useEffect, useState } from "react";
import type { RoadChartIndex } from "../../contracts/host";
import { useTracksCatalogueHost } from "../host";
import type { MapProjection } from "./InlineTrackMap";

/** The map's SVG frame in map units and the unzoomed layer's size in CSS pixels. */
interface RoadChartFrame { x: number; y: number; width: number; height: number; layerWidth: number; layerHeight: number }

/** Most tiles drawn per level; a zoom level never needs more than a screenful. */
const MAX_TILES = 64;
/** Screen pixels the thickening copies of a tile are shifted by. */
const THICKEN_PX = 0.6;
const THICKEN_OFFSETS = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]] as const;

function tilesIn(index: RoadChartIndex, level: number, bounds: { minX: number; minZ: number; maxX: number; maxZ: number }) {
  const size = index.tileM * 2 ** level;
  return (index.levels[level] ?? []).filter(([x, z]) =>
    x * size < bounds.maxX && (x + 1) * size > bounds.minX && z * size < bounds.maxZ && (z + 1) * size > bounds.minZ,
  ).slice(0, MAX_TILES);
}

/**
 * The game's road chart as transparent image tiles in map coordinates. The chart is a pyramid: the level
 * matching the zoom is drawn over the next coarser one, so the map never shows a gap while tiles load.
 * Reports `onReady` once the tile list is known, so the caller can drop its fallback road lines.
 */
export function RoadChartLayer({ endpoint, frame, project, zoom, pan, onReady }: {
  endpoint: string;
  frame: RoadChartFrame;
  project: MapProjection;
  zoom: number;
  pan: { x: number; y: number };
  onReady: (ready: boolean) => void;
}) {
  const { operations } = useTracksCatalogueHost();
  const [index, setIndex] = useState<RoadChartIndex | null>(null);
  const map = new URL(endpoint, "http://localhost").searchParams.get("map");

  useEffect(() => {
    let cancelled = false;
    void (map ? operations.roadChartIndex(map) : Promise.reject(new Error("Road chart endpoint has no map")))
      .then((next) => {
        if (cancelled) return;
        setIndex(next);
        onReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setIndex(null);
        onReady(false);
      });
    return () => {
      cancelled = true;
    };
  }, [map, operations, onReady]);

  if (!index) return null;

  const scale = Math.min(frame.layerWidth / frame.width, frame.layerHeight / frame.height);
  const offsetX = (frame.layerWidth - frame.width * scale) / 2;
  const offsetY = (frame.layerHeight - frame.height * scale) / 2;
  // The layer is scaled about its centre, so the visible part of it is the container shrunk by `zoom`.
  const toWorldX = (container: number) => frame.x + ((container - pan.x - frame.layerWidth / 2) / zoom + frame.layerWidth / 2 - offsetX) / scale;
  const toWorldZ = (container: number) => frame.y + ((container - pan.y - frame.layerHeight / 2) / zoom + frame.layerHeight / 2 - offsetY) / scale;
  const bounds = { minX: toWorldX(0), maxX: toWorldX(frame.layerWidth), minZ: toWorldZ(0), maxZ: toWorldZ(frame.layerHeight) };

  const available = Object.keys(index.levels).map(Number).sort((a, b) => a - b);
  // Tile texels per metre are `tilePx / (tileM * 2 ** level)`. Road lines are only a few texels wide, so go two levels
  // finer than the first level as sharp as the screen.
  const wanted = Math.floor(Math.log2(index.tilePx / index.tileM / (scale * zoom))) - 2;
  const finest = [...available].reverse().find((level) => level <= wanted) ?? available[0];
  if (finest === undefined) return null;
  const coarser = available.find((level) => level > finest);
  const levels = coarser === undefined ? [finest] : [coarser, finest];

  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {levels.flatMap((level) => {
        const size = index.tileM * 2 ** level;
        // Fine levels draw roads about a texel wide, thinner than a screen pixel when zoomed out; copies shifted
        // by half a screen pixel fatten them without changing their colours.
        const offsets = level === finest ? THICKEN_OFFSETS : [[0, 0] as const];
        return tilesIn(index, level, bounds).flatMap(([x, z]) => {
          const { left, top } = project(x * size, z * size);
          return offsets.map(([dx, dz]) => (
            <img
              key={`${level}/${x}/${z}/${dx}/${dz}`}
              src={`${endpoint}&level=${level}&x=${x}&z=${z}`}
              alt=""
              draggable={false}
              className="absolute max-w-none"
              style={{ left: left + (dx * THICKEN_PX) / zoom, top: top + (dz * THICKEN_PX) / zoom, width: size * scale, height: size * scale }}
            />
          ));
        });
      })}
    </div>
  );
}
