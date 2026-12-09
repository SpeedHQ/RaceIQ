import { createReadStream, createWriteStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";

const poseHeader = "epoch_s,x,y,z,heading_rad,pitch_rad,roll_rad";
const frameHeader = "frame,elapsed_ms,x,y,z,heading_rad,pitch_rad,roll_rad\n";
const gapThresholdMs = 100;
const maxPairIntervalMs = 150;

type Pose = { ms: number; x: number; y: number; z: number; heading?: number; pitch?: number; roll?: number };
type Gap = { fromMs: number; toMs: number; durationMs: number };

function numberCell(text: string | undefined, error: string) {
  const value = text?.trim() ? Number(text) : NaN;
  if (!Number.isFinite(value)) throw new Error(error);
  return value;
}

async function* readPoses(path: string): AsyncGenerator<Pose> {
  const source = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input: source, crlfDelay: Infinity });
  const angle = (text?: string) => text?.trim() ? numberCell(text, "Non-finite RaceIQ angle") : undefined;
  let header = false;
  let lastMs = -Infinity;
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      if (!header) {
        if (line !== poseHeader) throw new Error("Invalid RaceIQ pose CSV header");
        header = true;
        continue;
      }
      const [epoch, x, y, z, heading, pitch, roll] = line.split(",");
      const ms = numberCell(epoch, "No valid monotonic RaceIQ pose clock") * 1000;
      if (!Number.isFinite(ms) || ms < lastMs) throw new Error("No valid monotonic RaceIQ pose clock");
      lastMs = ms;
      yield { ms, x: numberCell(x, "Non-finite RaceIQ position"), y: numberCell(y, "Non-finite RaceIQ position"),
        z: numberCell(z, "Non-finite RaceIQ position"), heading: angle(heading), pitch: angle(pitch), roll: angle(roll) };
    }
  } finally {
    lines.close();
    source.destroy();
  }
}

// Python's round and math.remainder both use ties-to-even.
function roundEven(value: number) {
  const n = Math.round(value);
  return n - value === 0.5 && n % 2 !== 0 ? n - 1 : n;
}

function wrap(value: number) {
  const tau = 2 * Math.PI;
  return value - roundEven(value / tau) * tau;
}

function interpolateAngle(left: number | undefined, right: number | undefined, a: number, circular: boolean) {
  if (left === undefined || (a !== 0 && right === undefined)) return "";
  let value = left;
  if (a !== 0 && right !== undefined) value += a * (circular ? wrap(right - left) : right - left);
  return Number((circular ? wrap(value) : value).toPrecision(7));
}

function pairedValues(left: Pose, right: Pose, ms: number) {
  const a = (ms - left.ms) / (right.ms - left.ms);
  const position = (l: number, r: number) => Number((l * (1 - a) + r * a).toPrecision(9));
  return [position(left.x, right.x), position(left.y, right.y), position(left.z, right.z),
    interpolateAngle(left.heading, right.heading, a, true), interpolateAngle(left.pitch, right.pitch, a, false),
    interpolateAngle(left.roll, right.roll, a, true)].join(",");
}

export async function pairFrames(folder: string, frameEpochMs: number[]): Promise<void> {
  const origin = frameEpochMs[0];
  if (!frameEpochMs.length || frameEpochMs.some((ms, i) => !Number.isFinite(ms) || (i > 0 && ms < frameEpochMs[i - 1]))) {
    throw new Error("No valid monotonic video frame clock");
  }
  // Preserve microsecond resolution without exposing floating-point noise in the gap report.
  const millis = (ms: number) => Math.round(ms * 1000) / 1000;
  const elapsed = (ms: number) => millis(ms - origin);
  const gap = (start: number, end: number): Gap => ({ fromMs: elapsed(start), toMs: elapsed(end), durationMs: millis(end - start) });
  const videoGaps: (Gap & { telemetrySamplesStrictlyInside: number })[] = [];
  for (let i = 1; i < frameEpochMs.length; i++) {
    const start = frameEpochMs[i - 1], end = frameEpochMs[i];
    if (millis(end - start) >= gapThresholdMs) videoGaps.push({ ...gap(start, end), telemetrySamplesStrictlyInside: 0 });
  }

  const telemetryGaps: Gap[] = [];
  let sampleCount = 0, matchedFrames = 0;
  let firstMs: number | null = null, lastMs: number | null = null;
  async function* frameRows() {
    yield frameHeader;
    let frame = 0, gapIndex = 0;
    let left: Pose | undefined;
    for await (const right of readPoses(join(folder, "poses.csv"))) {
      const when = elapsed(right.ms);
      firstMs ??= when;
      lastMs = when;
      sampleCount++;
      if (left && millis(right.ms - left.ms) >= gapThresholdMs) telemetryGaps.push(gap(left.ms, right.ms));
      while (gapIndex < videoGaps.length && when >= videoGaps[gapIndex].toMs) gapIndex++;
      if (gapIndex < videoGaps.length && when > videoGaps[gapIndex].fromMs) videoGaps[gapIndex].telemetrySamplesStrictlyInside++;

      // Strict upper bracket matches bisect_right, including duplicate poses and an exact final timestamp.
      while (frame < frameEpochMs.length && frameEpochMs[frame] < right.ms) {
        const t = frameEpochMs[frame];
        let values = ",,,,,";
        if (left && right.ms - left.ms <= maxPairIntervalMs) {
          values = pairedValues(left, right, t);
          matchedFrames++;
        }
        yield `${frame},${roundEven(t - origin)},${values}\n`;
        frame++;
      }
      left = right;
    }
    for (; frame < frameEpochMs.length; frame++) yield `${frame},${roundEven(frameEpochMs[frame] - origin)},,,,,,\n`;
  }

  await pipeline(frameRows(), createWriteStream(join(folder, "frames.csv"), { flags: "wx" }));
  // Inter-sample gaps alone miss a sampler that stopped before video even began.
  const missingCoverage: Gap[] = [];
  const lastFrame = frameEpochMs[frameEpochMs.length - 1]!;
  const headEnd = Math.min(lastFrame, origin + (firstMs ?? Infinity));
  const tailStart = Math.max(origin, origin + (lastMs ?? -Infinity));
  if (headEnd - origin >= gapThresholdMs) missingCoverage.push(gap(origin, headEnd));
  if (sampleCount && lastFrame - tailStart >= gapThresholdMs) missingCoverage.push(gap(tailStart, lastFrame));
  const diagnostics = {
    videoStartEpochMs: origin, gapThresholdMs, matchedFrames,
    video: { sampleCount: frameEpochMs.length, firstMs: 0, lastMs: elapsed(frameEpochMs[frameEpochMs.length - 1]), gaps: videoGaps },
    telemetry: { sampleCount, firstMs, lastMs, gaps: telemetryGaps, missingCoverage },
  };
  await writeFile(join(folder, "diagnostics.json"), JSON.stringify(diagnostics) + "\n", { flag: "wx" });
  console.log(`${matchedFrames}/${frameEpochMs.length} video frames paired to RaceIQ positions. ${folder}`);
  if (videoGaps.length || telemetryGaps.length || missingCoverage.length) console.warn(
    `Gaps >=${gapThresholdMs} ms: ${videoGaps.length} video, ${telemetryGaps.length} between poses, ${missingCoverage.length} unbracketed telemetry edges. See diagnostics.json.`,
  );
  if (!sampleCount) throw new Error("No valid monotonic RaceIQ pose clock");
  if (!matchedFrames) throw new Error("No time overlap with live game poses; video kept, training blocked");
}
