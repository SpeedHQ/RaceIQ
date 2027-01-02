export interface PaintImage {
  mediaType: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
}

const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));

function pngSize(view: DataView): [number, number] | undefined {
  if (view.byteLength < 24 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) return;
  return [view.getUint32(16), view.getUint32(20)];
}

const isFrameStart = (marker: number) => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

/** A JPEG names its size in the first start-of-frame segment. */
function jpegSize(view: DataView): [number, number] | undefined {
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return;
  for (let at = 2; at + 9 <= view.byteLength;) {
    if (view.getUint8(at) !== 0xff) return;
    const marker = view.getUint8(at + 1);
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (isFrameStart(marker)) return [view.getUint16(at + 7), view.getUint16(at + 5)];
    if (marker === 0xda || marker === 0xd9) return;
    at += 2 + view.getUint16(at + 2);
  }
  return undefined;
}

function webpSize(bytes: Uint8Array, view: DataView): [number, number] | undefined {
  if (bytes.length < 30 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 12) !== "WEBP") return;
  const format = ascii(bytes, 12, 16);
  if (format === "VP8X") return [(view.getUint32(23, true) >>> 8) + 1, (view.getUint32(26, true) >>> 8) + 1];
  if (format === "VP8L" && bytes[20] === 0x2f) {
    const packed = view.getUint32(21, true);
    return [(packed & 0x3fff) + 1, (packed >>> 14 & 0x3fff) + 1];
  }
  if (format === "VP8 " && ascii(bytes, 23, 26) === "\x9d\x01\x2a") return [view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff];
  return undefined;
}

const MAX_IMAGE_SIDE = 8192;
const usable = ([width, height]: [number, number]) => width > 0 && height > 0 && Math.max(width, height) <= MAX_IMAGE_SIDE;

/** The type and size of a PNG, JPEG or WebP, from its own header; undefined for anything else or a side over 8192 pixels. */
export function readImage(bytes: Uint8Array): PaintImage | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readers = [["image/png", pngSize(view)], ["image/jpeg", jpegSize(view)], ["image/webp", webpSize(bytes, view)]] as const;
  for (const [mediaType, size] of readers) {
    if (size && usable(size)) return { mediaType, width: size[0], height: size[1] };
  }
  return undefined;
}
