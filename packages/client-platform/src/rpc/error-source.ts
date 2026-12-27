export interface SourceFrame { name?: string; url: string; line: number; column: number; }
type SourceMapping = readonly [generatedColumn: number, originalLine: number, originalColumn: number];

const MAX_SOURCE_FRAMES = 3;
const FRAME_PATTERN = /^\s*(?:at (?:async )?(?:(.+?) \()?|(.*?)@)(\S+):(\d+):(\d+)\)?$/;
const LIBRARY_PATTERN = /\/node_modules\/|\/\.vite\/|\/@vite\/|\/@react-refresh|^node:/;
const INLINE_MAP_PATTERN = /\/\/# sourceMappingURL=data:application\/json[^,\n]*;base64,([A-Za-z0-9+/=]+)\s*$/;
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const mappingsByUrl = new Map<string, Promise<SourceMapping[][] | null>>();

export function parseSourceFrames(stack: string | null | undefined): SourceFrame[] {
  const frames: SourceFrame[] = [];
  for (const text of stack?.split("\n") ?? []) {
    const match = FRAME_PATTERN.exec(text);
    if (!match || LIBRARY_PATTERN.test(match[3]!)) continue;
    frames.push({ name: match[1] || match[2] || undefined, url: match[3]!, line: Number(match[4]), column: Number(match[5]) });
    if (frames.length === MAX_SOURCE_FRAMES) break;
  }
  return frames;
}

export function formatSourceFrames(frames: readonly SourceFrame[]): string {
  return frames.map(({ name, url, line, column }) => `${sourcePath(url)}:${line}:${column}${name ? ` (${name})` : ""}`).join(" < ").slice(0, 1000);
}

/** Vite serves transformed modules, so raw stack lines do not match files on disk. */
export async function resolveSourceFrames(frames: readonly SourceFrame[]): Promise<SourceFrame[]> {
  return Promise.all(frames.map(async (frame) => {
    let pending = mappingsByUrl.get(frame.url);
    if (!pending) {
      pending = loadMappings(frame.url).catch(() => null);
      mappingsByUrl.set(frame.url, pending);
    }
    const mapping = findMapping(await pending, frame);
    return mapping ? { ...frame, line: mapping[1] + 1, column: mapping[2] + 1 } : frame;
  }));
}

export function findMapping(lines: SourceMapping[][] | null, frame: SourceFrame): SourceMapping | undefined {
  if (!lines) return undefined;
  const exact = lines[frame.line - 1]?.findLast(([column]) => column <= frame.column - 1);
  // Generated JSX lines can lack segments; the closest earlier one belongs to the same expression.
  return exact ?? lines.slice(0, frame.line - 1).findLast((segments) => segments.length > 0)?.at(-1);
}

function sourcePath(url: string): string {
  if (!URL.canParse(url)) return url;
  return decodeURIComponent(new URL(url).pathname)
    .replace(/^\/@fs\/.*?\/(?=(?:apps|packages)\/)/, "")
    .replace(/^\/src\//, "apps/client/src/")
    .replace(/^\//, "");
}

async function loadMappings(url: string): Promise<SourceMapping[][] | null> {
  if (new URL(url).origin !== location.origin) return null;
  const code = await (await fetch(url)).text();
  const encoded = INLINE_MAP_PATTERN.exec(code)?.[1];
  if (!encoded) return null;
  const map: unknown = JSON.parse(atob(encoded));
  return typeof map === "object" && map !== null && "mappings" in map && typeof map.mappings === "string" ? decodeMappings(map.mappings) : null;
}

export function decodeMappings(mappings: string): SourceMapping[][] {
  let originalLine = 0;
  let originalColumn = 0;
  return mappings.split(";").map((line) => {
    let generatedColumn = 0;
    const segments: SourceMapping[] = [];
    for (const segment of line.split(",")) {
      const [columnDelta, sourceDelta, lineDelta, originalColumnDelta] = decodeVlq(segment);
      if (columnDelta === undefined) continue;
      generatedColumn += columnDelta;
      if (sourceDelta === undefined) continue;
      originalLine += lineDelta!;
      originalColumn += originalColumnDelta!;
      segments.push([generatedColumn, originalLine, originalColumn]);
    }
    return segments;
  });
}

function decodeVlq(segment: string): number[] {
  const values: number[] = [];
  let value = 0;
  let shift = 0;
  for (const character of segment) {
    const digit = BASE64.indexOf(character);
    value |= (digit & 31) << shift;
    if (digit & 32) { shift += 5; continue; }
    values.push(value & 1 ? -(value >> 1) : value >> 1);
    value = 0;
    shift = 0;
  }
  return values;
}
