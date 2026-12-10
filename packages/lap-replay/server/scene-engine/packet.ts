// The wire contract every game's track scene shares with the viewer's venue stream.

export const sceneHeaders = {
  "Cache-Control": "no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

export const packetHeaders = { ...sceneHeaders, "Content-Type": "application/octet-stream" };

export function sceneError(status: 400 | 404 | 422 | 503, error: string): Response {
  return Response.json({ error }, { status, headers: sceneHeaders });
}

export type SceneBounds = [minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number];

/** What the viewer needs before it streams: the base cell, the detail cells and where they are. */
export interface SceneDirectory {
  cellSize: number;
  cells: string[];
  cellBounds: Record<string, SceneBounds>;
  meshCount: number;
  placements: number;
  roadBounds: SceneBounds;
}

/** One venue's streamable assets: `cell`, `mesh` and `material` packets by ID, plus any kinds a game adds. */
export interface SceneResources {
  directory: SceneDirectory;
  resource(kind: string, id: string): Response | Promise<Response>;
}

type Span = readonly [number, number];

/** A packet before its header is written. Spans in `meta` are offsets into the concatenated `parts`. */
export interface PacketContent<T = unknown> {
  meta: T;
  parts: BlobPart[];
}

// Asset-local offsets let the browser discard one resource without retaining unrelated buffers.
export function packetContent<T>(build: (append: (array: Float32Array | Uint32Array | Uint16Array | Uint8Array) => Span) => T): PacketContent<T> {
  const parts: BlobPart[] = [];
  let size = 0;
  const meta = build(array => {
    const padding = (4 - size % 4) % 4;
    if (padding) { parts.push(new Uint8Array(padding)); size += padding; }
    const offset = size;
    parts.push(new Uint8Array(array.buffer as ArrayBuffer, array.byteOffset, array.byteLength));
    size += array.byteLength;
    return [offset, array.length];
  });
  return { meta, parts };
}

export function packetBlob({ meta, parts }: PacketContent): Blob {
  const header = new TextEncoder().encode(JSON.stringify(meta));
  const prefix = new Uint8Array(4 + Math.ceil(header.length / 4) * 4);
  new DataView(prefix.buffer).setUint32(0, header.length, true);
  prefix.set(header, 4);
  return new Blob([prefix, ...parts], { type: "application/octet-stream" });
}

export function packet(build: Parameters<typeof packetContent>[0]): Blob {
  return packetBlob(packetContent(build));
}
