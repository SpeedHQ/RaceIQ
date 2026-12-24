import type { GameId } from "@raceiq/shared/games/ids";
import { type CSSProperties, useState } from "react";

type CarArtKind = "studio" | "photo" | "render" | "cutout" | "cutout-low" | "cutout-wide";

function carArtKind(gameId: GameId): CarArtKind {
  switch (gameId) {
    case "ac-evo": return "studio";
    case "acc": return "photo";
    case "iracing": return "render";
    case "f1-2025": return "cutout-wide";
    case "lmu": return "cutout-low";
    default: return "cutout";
  }
}

interface CarArtProps { gameId: GameId; src: string; className?: string; onError: () => void }

/** A car picture trimmed to the car itself; how depends on what kind of file the game ships. */
export function CarArt({ gameId, src, className = "", onError }: CarArtProps) {
  const kind = carArtKind(gameId);
  return kind.startsWith("cutout")
    ? <CarCutout kind={kind} src={src} className={className} onError={onError} />
    : <img className={`car-art ${className}`} data-art={kind} src={src} alt="" onError={onError} />;
}

/** The car's bounding box inside its image, as fractions of the image size. */
interface CarBounds { left: number; top: number; width: number; height: number; ratio: number }

const MEASURE_WIDTH = 640;
const VISIBLE_ALPHA = 20;

function opaqueBox(pixels: Uint8ClampedArray, width: number, height: number) {
  let minX = width, maxX = -1, minY = height, maxY = -1;
  for (let index = 0; index < width * height; index++) {
    if (pixels[index * 4 + 3]! <= VISIBLE_ALPHA) continue;
    const x = index % width, y = Math.floor(index / width);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    maxY = y;
  }
  return maxX < 0 ? null : { minX, maxX, minY, maxY };
}

function measureCar(image: HTMLImageElement): CarBounds {
  const imageRatio = image.naturalWidth / image.naturalHeight;
  const wholeImage = { left: 0, top: 0, width: 1, height: 1, ratio: imageRatio };
  const canvas = document.createElement("canvas");
  const width = canvas.width = Math.min(MEASURE_WIDTH, image.naturalWidth);
  const height = canvas.height = Math.max(1, Math.round(width / imageRatio));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return wholeImage;
  context.drawImage(image, 0, 0, width, height);
  const box = opaqueBox(context.getImageData(0, 0, width, height).data, width, height);
  if (!box) return wholeImage;
  const { minX, maxX, minY, maxY } = box;
  const carWidth = maxX - minX + 1;
  const carHeight = maxY - minY + 1;
  return { left: minX / width, top: minY / height, width: carWidth / width, height: carHeight / height, ratio: carWidth / carHeight };
}

/** Transparent margins differ per car file, so the image is cropped to the car before it is sized. */
function CarCutout({ kind, src, className, onError }: Omit<CarArtProps, "gameId"> & { kind: CarArtKind }) {
  const [bounds, setBounds] = useState<CarBounds | null>(null);
  return <span className={`car-art car-cutout ${className}`} data-art={kind} style={bounds ? { "--car-ratio": bounds.ratio } as CSSProperties : { visibility: "hidden" }}>
    <img
      src={src}
      alt=""
      onLoad={(event) => setBounds(measureCar(event.currentTarget))}
      onError={onError}
      style={bounds ? { width: `${100 / bounds.width}%`, left: `${-100 * bounds.left / bounds.width}%`, top: `${-100 * bounds.top / bounds.height}%` } : undefined}
    />
  </span>;
}
