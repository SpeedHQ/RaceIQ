import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { fillNormSuspension } from "@raceiq/telemetry-core/telemetry/normalization";

type CodecMeta = Partial<Pick<TelemetryPacket, "gameId" | "carId" | "trackId" | "acc" | "f1">>;

function applyMeta(packet: TelemetryPacket, meta: CodecMeta, isFirstFrame: boolean): void {
  if (meta.gameId) packet.gameId = meta.gameId;
  if (typeof meta.carId === "string") packet.carId = meta.carId;
  if (typeof meta.trackId === "string") packet.trackId = meta.trackId;
  // The blob holds the first frame's sample only, so later ACC values are missing, not equal to it.
  if (meta.acc && isFirstFrame) packet.acc = meta.acc;
  if (meta.f1) packet.f1 = meta.f1;
}

/**
 * Reads the CSV telemetry of older exports. RaceIQ no longer writes this format.
 * An optional JSON line before the CSV header holds the game, car and track, and one ACC or F1 sample.
 */
export function decompressTelemetry(blob: Buffer): TelemetryPacket[] {
  let decompressed: Uint8Array;
  try {
    decompressed = Bun.gunzipSync(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength) as ArrayBuffer);
  } catch (err) {
    console.error("[DB] Failed to decompress telemetry blob:", err);
    return [];
  }
  const text = new TextDecoder().decode(decompressed);
  const nl = text.indexOf("\n");
  if (nl === -1) return [];

  let meta: CodecMeta | null = null;
  let headerStart = 0;
  const firstLine = text.slice(0, nl);

  // Detect JSON meta line (starts with '{')
  if (firstLine.charCodeAt(0) === 123) {
    try { meta = JSON.parse(firstLine); } catch {}
    headerStart = nl + 1;
  }

  const headerEnd = text.indexOf("\n", headerStart);
  if (headerEnd === -1) return [];
  const fields = text.slice(headerStart, headerEnd).split(",");
  const body = text.slice(headerEnd + 1);
  const lines = body.split("\n");
  const result: TelemetryPacket[] = new Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const vals = lines[i].split(",");
    const p = { carId: "", trackId: "" } as TelemetryPacket;
    for (let j = 0; j < fields.length; j++) {
      if (vals[j] === "") continue;
      // Historical numeric CSV identity columns are source data, not packet fields.
      if (fields[j] === "CarOrdinal" || fields[j] === "TrackOrdinal") {
        if (meta?.gameId !== "ac-evo") {
          p[fields[j] === "CarOrdinal" ? "carId" : "trackId"] = vals[j];
        }
      } else {
        (p as unknown as Record<string, unknown>)[fields[j]] = Number(vals[j]);
      }
    }
    if (meta) applyMeta(p, meta, i === 0);
    fillNormSuspension(
      p,
      p.gameId
        ? tryGetGame(p.gameId)?.suspensionTravelRangeMm
        : undefined,
    );
    result[i] = p;
  }
  return result;
}
