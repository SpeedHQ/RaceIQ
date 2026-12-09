/** Decode a timestamped RaceIQ capture, or sample AC EVO directly without starting RaceIQ. */
import { closeSync, createReadStream, openSync, unlinkSync, writeSync } from "node:fs";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { BufferedKunosMemoryReader } from "@raceiq/backend-core/games/kunos/buffered-memory-reader";
import { acquireHighResolutionTimer, releaseHighResolutionTimer } from "@raceiq/backend-core/games/shared/win-timer-resolution";
import { ACEVO_STATUS, GRAPHICS_EVO, PHYSICS, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { ACEVO_PACKED_MAGIC, unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { iterateSessionCaptureRecordsAsync } from "@raceiq/capture-formats/session/framing";
import { type AcEvoParserCache, createAcEvoParserCache, parseAcEvoBuffers, restoreAcEvoParserCheckpoint } from "@raceiq/game-ac-evo/parser";

type Triplet = { physics: Buffer; graphics: Buffer; staticData: Buffer };

class PoseCsv {
  rows = 0;
  startMs?: number;
  private lastMs?: number;
  private hasEpoch = false;

  constructor(private fd: number, private liveCoordinates: boolean) {}

  observe(timeMs: number) {
    if (this.startMs === undefined) {
      this.startMs = timeMs;
      // Live acquisitions use Date.now(). Small relative clocks must never be paired as Unix epochs.
      this.hasEpoch = timeMs >= Date.UTC(2000, 0, 1);
      writeSync(this.fd, this.liveCoordinates ? "epoch_s,x,y,z,heading_rad,pitch_rad,roll_rad\n" : `time_s,x,y,z,heading,pitch,roll${this.hasEpoch ? ",epoch_s" : ""}\n`);
    }
    if (this.lastMs !== undefined && timeMs < this.lastMs) throw new Error("Acquisition clock moved backwards; use a single chronological recording");
    this.lastMs = timeMs;
  }

  sample(t: Triplet, cache: AcEvoParserCache, timeMs: number, context = false) {
    if (!context) this.observe(timeMs);
    const packet = parseAcEvoBuffers(t.physics, t.graphics, t.staticData, cache, timeMs);
    if (!packet) throw new Error("Unsupported or truncated AC EVO shared-memory pages");
    if (context || !packet.IsRaceOn) return;
    const active = t.graphics.readUInt8(GRAPHICS_EVO.active_cars.offset);
    // Before calibration the RaceIQ parser assumes slot zero. That is only safe in solo sessions.
    if (!active || (active > 1 && cache.playerSlotState.slot < 0)) return;
    const { PositionX: x, PositionY: y, PositionZ: z } = packet;
    if (![x, y, z].every(Number.isFinite) || (x === 0 && y === 0 && z === 0)) return;
    if (this.liveCoordinates) {
      writeSync(this.fd, `${timeMs / 1000},${x},${y},${z},${Number.isFinite(packet.Yaw) ? packet.Yaw : ""},${Number.isFinite(packet.Pitch) ? packet.Pitch : ""},${Number.isFinite(packet.Roll) ? packet.Roll : ""}\n`);
    } else {
      const row: (string | number)[] = [(timeMs - this.startMs!) / 1000, x, y, z,
        ...[packet.Yaw, packet.Pitch, packet.Roll].map(v => Number.isFinite(v) ? v : "")];
      if (this.hasEpoch) row.push(timeMs / 1000);
      writeSync(this.fd, row.join(",") + "\n");
    }
    this.rows++;
  }
}

async function decode(input: string, out: PoseCsv) {
  const consume = async (stream: AsyncIterable<Uint8Array>) => {
    let cache = createAcEvoParserCache();
    let context = false;
    for await (const r of iterateSessionCaptureRecordsAsync(stream)) {
      switch (r.kind) {
        case "segment-boundary": cache = createAcEvoParserCache(); context = false; break;
        case "segment-context": context = true; break;
        case "segment-context-end": context = false; break;
        case "parser-bootstrap":
          if (r.gameId !== "ac-evo") throw new Error(`Expected AC EVO bootstrap, found ${r.gameId}`);
          cache = restoreAcEvoParserCheckpoint(r.payload);
          break;
        case "frame": {
          if (r.frame.length < 4 || r.frame.readUInt32LE(0) !== ACEVO_PACKED_MAGIC) throw new Error(`Not an AC EVO recording at byte ${r.offset}`);
          const triplet = unpackTriplet(r.frame);
          if (!triplet) throw new Error(`Invalid AC EVO triplet at byte ${r.offset}`);
          if (!context && r.frameTimeMs === undefined) throw new Error(`Missing acquisition timestamp at byte ${r.offset}; cannot derive video time from packet IDs`);
          out.sample(triplet, cache, r.frameTimeMs ?? 0, context);
          break;
        }
      }
    }
  };
  const source = createReadStream(input);
  if (/\.gz$/i.test(input)) await pipeline(source, createGunzip(), consume);
  else await consume(source);
}

async function live(out: PoseCsv) {
  if (process.platform !== "win32") throw new Error("Live AC EVO capture requires Windows");
  const reader = new BufferedKunosMemoryReader({
    physicsName: "Local\\acevo_pmf_physics", graphicsName: "Local\\acevo_pmf_graphics", staticName: "Local\\acevo_pmf_static",
    physicsSize: PHYSICS.SIZE, graphicsSize: GRAPHICS_EVO.SIZE, staticSize: STATIC_EVO.SIZE,
    sessionIdOffset: null, logPrefix: "AC EVO splat",
  });
  const stdin = createInterface({ input: process.stdin, terminal: false });
  const { promise: stopped, resolve, reject: fail } = Promise.withResolvers<void>();
  const stop = () => resolve();
  stdin.once("line", stop).once("close", stop);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let timer: NodeJS.Timeout | undefined;
  let cache = createAcEvoParserCache();
  let lastGraphicsId: number | undefined;
  acquireHighResolutionTimer();
  try {
    reader.start();
    timer = setInterval(() => {
      try {
        const t = reader.getDebugBuffers();
        if (!t) return;
        if (t.graphics.readInt32LE(GRAPHICS_EVO.status.offset) !== ACEVO_STATUS.AC_LIVE) {
          if (lastGraphicsId !== undefined) cache = createAcEvoParserCache();
          lastGraphicsId = undefined;
          return;
        }
        const id = t.graphics.readInt32LE(GRAPHICS_EVO.packetId.offset);
        if (id === lastGraphicsId) return; // Do not re-stamp stale coordinates, even if physics advances.
        if (lastGraphicsId !== undefined && id < lastGraphicsId) cache = createAcEvoParserCache();
        lastGraphicsId = id;
        const wasEmpty = !out.rows;
        out.sample(t, cache, Date.now());
        if (wasEmpty && out.rows) console.log("SPLAT_READY " + JSON.stringify({
          carModel: cache.lastCarModel || null, track: cache.lastTrack || null,
          layout: cache.lastTrackConfiguration || null, trackId: cache.trackId || null,
        }));
      } catch (err) { fail(err); }
    }, 8);
    await stopped;
  } finally {
    clearInterval(timer);
    stdin.close();
    process.stdin.pause();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await reader.stop();
    releaseHighResolutionTimer();
  }
}

const [source, dest, ...rest] = process.argv.slice(2);
try {
  if (!source || !dest || rest.length) throw new Error("Usage: bun scripts/dev/splat-recording.ts INPUT.bin[.gz]|--live OUTPUT.csv");
  const fd = openSync(dest, "wx"); // Never truncate an existing capture or overwrite input.
  const out = new PoseCsv(fd, source === "--live");
  let complete = false;
  try {
    if (source === "--live") await live(out);
    else await decode(source, out);
    if (!out.rows) throw new Error("No valid live player poses found");
    complete = true;
    console.error(`Wrote ${out.rows} poses to ${dest}`);
  } finally {
    closeSync(fd);
    if (!complete && (source !== "--live" || !out.rows)) unlinkSync(dest);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
