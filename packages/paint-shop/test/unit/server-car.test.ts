import { describe, expect, test } from "bun:test";
import { NewLayerSchema, paintCoverage, readPaintSurface } from "../../contracts";
import { readImage } from "../../server/image";
import { sheetOverlap } from "../../server/sheet-overlap";
import { paintZones } from "../../server/zones";
import { syntheticCarGlb } from "../support/synthetic-car";

const surface = readPaintSurface(syntheticCarGlb())!;

describe("livery sheet overlap", () => {
  test("is zero when every panel has its own area", () => expect(sheetOverlap(surface)).toBe(0));

  test("is the share of the sheet two panels use", () => {
    expect(sheetOverlap(readPaintSurface(syntheticCarGlb({ repeatsSheet: true }))!)).toBeCloseTo(1 / 11, 2);
  });
});

test("every zone is a placement that lands on its side of the car", () => {
  const zones = paintZones(surface);
  const clipped = zones.filter(({ id, side, x, y, width, height }) => paintCoverage(surface, NewLayerSchema.parse({
    kind: "shape", shape: "rectangle", name: id, color: "#000000", placement: { side, x, y, width, height },
  })) < 0.95);
  expect(clipped).toEqual([]);
  const bonnet = zones.find(({ id }) => id === "bonnet")!;
  expect(bonnet).toMatchObject({ side: "top", width: 1.08, height: 0.8 });
  expect(bonnet.x).toBeLessThan(zones.find(({ id }) => id === "engine_cover")!.x);
});

describe("image headers", () => {
  const webp = (format: string, body: number[]) => new Uint8Array([...Buffer.from(`RIFF\0\0\0\0WEBP${format}\0\0\0\0`, "latin1"), ...body, ...Array.from({ length: 12 }, () => 0)]);

  test("a JPEG is sized from its frame, not its thumbnail segment", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc2, 0, 17, 8, 0x01, 0x2c, 0x02, 0x58, 3]);
    expect(readImage(jpeg)).toEqual({ mediaType: "image/jpeg", width: 600, height: 300 });
  });

  test("each kind of WebP is sized", () => {
    const size = { mediaType: "image/webp", width: 600, height: 300 };
    expect(readImage(webp("VP8X", [0, 0, 0, 0, 0x57, 0x02, 0, 0x2b, 0x01, 0]))).toEqual(size as never);
    expect(readImage(webp("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0x58, 0x02, 0x2c, 0x01]))).toEqual(size as never);
    const packed = 599 | 299 << 14;
    expect(readImage(webp("VP8L", [0x2f, packed & 255, packed >> 8 & 255, packed >> 16 & 255, packed >> 24 & 255]))).toEqual(size as never);
  });

  test("a cut-off file is refused", () => expect(readImage(new Uint8Array([0xff, 0xd8, 0xff]))).toBeUndefined());
});
