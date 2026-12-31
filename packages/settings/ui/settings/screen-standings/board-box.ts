import type { NormalizedRect, ScreenStandingsGame } from "@raceiq/shared/telemetry/live/screen-standings";
import { SCREEN_STANDINGS_LAYOUTS } from "@raceiq/shared/telemetry/live/screen-standings-layouts";

export interface ImageSize { width: number; height: number }

/** In snapshot pixels. */
export interface BoardBox { x: number; y: number; width: number; height: number }

export type BoxCorner = "nw" | "ne" | "sw" | "se";

/** What a box may look like on one snapshot. */
export interface BoxLimits { image: ImageSize; aspect: number; minWidth: number; maxWidth: number }

/** Text in lower rows cannot be read. */
const MIN_ROW_HEIGHT = 10;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function boxLimits(gameId: ScreenStandingsGame, image: ImageSize): BoxLimits {
  const { region, rows } = SCREEN_STANDINGS_LAYOUTS[gameId];
  const aspect = region.width / region.height;
  const maxWidth = Math.min(image.width, image.height * aspect);
  return { image, aspect, maxWidth, minWidth: Math.min(maxWidth, region.width * MIN_ROW_HEIGHT / rows.height) };
}

function placeBox(x: number, y: number, wantedWidth: number, { image, aspect, minWidth, maxWidth }: BoxLimits): BoardBox {
  const width = clamp(wantedWidth, minWidth, maxWidth);
  const height = width / aspect;
  return { x: clamp(x, 0, image.width - width), y: clamp(y, 0, image.height - height), width, height };
}

/** The game's default place. Windows of another shape keep the board's distance to the nearest edges. */
export function defaultBox(gameId: ScreenStandingsGame, limits: BoxLimits): BoardBox {
  const { window, region } = SCREEN_STANDINGS_LAYOUTS[gameId];
  const { image } = limits;
  const scale = Math.min(image.width / window.width, image.height / window.height);
  const width = region.width * scale;
  const height = region.height * scale;
  return placeBox(
    region.x / (window.width - region.width) * (image.width - width),
    region.y / (window.height - region.height) * (image.height - height),
    width,
    limits,
  );
}

/** Restores the board's shape when the window had another one when the area was saved. */
export function boxFromRegion(region: NormalizedRect, limits: BoxLimits): BoardBox {
  const { image, aspect } = limits;
  const width = Math.min(region.width * image.width, region.height * image.height * aspect);
  return placeBox(region.x * image.width, region.y * image.height, width, limits);
}

export function regionFromBox(box: BoardBox, { image }: BoxLimits): NormalizedRect {
  return {
    x: box.x / image.width,
    y: box.y / image.height,
    width: Math.min(1, box.width / image.width),
    height: Math.min(1, box.height / image.height),
  };
}

export function moveBox(box: BoardBox, dx: number, dy: number, limits: BoxLimits): BoardBox {
  return placeBox(box.x + dx, box.y + dy, box.width, limits);
}

/** Keeps the top left corner, and moves the box only when it would leave the image. */
export function resizeBox(box: BoardBox, width: number, limits: BoxLimits): BoardBox {
  return placeBox(box.x, box.y, width, limits);
}

/** Drags one corner while the opposite corner stays where it is. */
export function dragCorner(start: BoardBox, corner: BoxCorner, dx: number, dy: number, limits: BoxLimits): BoardBox {
  const { image, aspect, minWidth } = limits;
  const east = corner.endsWith("e");
  const south = corner.startsWith("s");
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  const outwardX = east ? dx : -dx;
  const outwardY = south ? dy : -dy;
  const growth = (outwardX * start.width + outwardY * start.height) / (start.width ** 2 + start.height ** 2);
  const room = Math.min(east ? image.width - start.x : right, (south ? image.height - start.y : bottom) * aspect);
  const width = clamp(start.width * (1 + growth), minWidth, room);
  return placeBox(east ? start.x : right - width, south ? start.y : bottom - width / aspect, width, limits);
}
