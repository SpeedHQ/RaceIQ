import { readAcEvoPackets, readKunosFramesOnce } from "../support/recordings";
import { registerGame } from "@raceiq/shared/games/registry";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { acEvoServerAdapter } from "../../src/index";
import { acEvoRecordingSupport } from "../support/recordings";
/**
 * AC Evo v0.6 shared memory recording smoke test.
 *
 * Globs the latest ac-evo-*.bin in packages/test-fixtures/artifacts/sessions and validates the v0.6
 * parser against it. Skipped if no recording exists.
 *
 * v0.6 confirmed working (via `Local\acevo_pmf_*` mappings, not ACC's acpmf_*):
 *   - Physics live at ~300 Hz (speed, rpm, gear, tire temps, pressures)
 *   - Graphics live at ~60 Hz (status, lap times, npos, car_model)
 *   - Static may be empty in solo/time-attack sessions — session=-1 (AC_UNKNOWN)
 */
import { describe, test, expect, beforeAll } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { CapturedLap } from "@raceiq/game-sdk/telemetry/pipeline-ports"
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { parseDumpOnce } from "@raceiq/test-support/recordings/parse-dump-once";
import { parseAcEvoLapIndex } from "../../src/lap-index";
import { createAcEvoParserCache } from "../../src/parser";
import { LapDetectorAcEvo } from "../../src/lap-detector";
import { assertValidLapHasSectors } from "@raceiq/test-support/laps/assertions";
import { resolveTrack } from "@raceiq/backend-core/tracks/info";
import { resolveLapAnalysisContext } from "@raceiq/backend-core/lap-analysis/insights";
import { runInsightScan } from "@raceiq/analysis-core/racing/analysis/laps/insights/scan";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";

type CapturedLapWithPackets = CapturedLap & { packets: TelemetryPacket[] };

function longestNativeInvalidRun(packets: readonly TelemetryPacket[]): number {
	let run = 0;
	let longest = 0;
	for (const packet of packets) {
		run = packet.acc?.isValidLap === false ? run + 1 : 0;
		longest = Math.max(longest, run);
	}
	return longest;
}

function describeLap({ lapNumber, lapTime, isValid, invalidReason, sectors }: CapturedLap): string {
	const sectorText = sectors
		? `${sectors.map((time, index) => `s${index + 1}=${time.toFixed(3)}`).join(" ")} Σ=${sectors.reduce((sum, time) => sum + time, 0).toFixed(3)}`
		: "sectors=null";
	const validity = isValid ? "valid" : "invalid";
	const reason = invalidReason ? ` (${invalidReason})` : "";
	return `lap ${lapNumber}: ${lapTime.toFixed(3)}s ${validity}${reason} ${sectorText}`;
}

const AC_EVO_RECORDING =
	"packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz";
const recording = existsSync(AC_EVO_RECORDING) ? AC_EVO_RECORDING : null;

let packets: TelemetryPacket[] = [];
let carModel: string | null = null;
let trackName: string | null = null;
let laps: CapturedLapWithPackets[] = [];

beforeAll(async () => {
	if (!recording) return;
	registerGame(acEvoServerAdapter);
 registerServerGame(acEvoServerAdapter);
	const result = readAcEvoPackets(recording);
	packets = result.packets;
	carModel = result.carModel;
	trackName = result.trackName;
	// Also run through the full pipeline so we get lap detection + outlap/inlap classification
	const dump = await parseDumpOnce(acEvoRecordingSupport, recording);
	if (dump.laps.some((lap) => lap.packets === undefined)) {
		throw new Error("parseDump returned a lap without test packets");
	}
	laps = dump.laps as CapturedLapWithPackets[];
}, 120_000);

describe("AC Evo v0.6 recording", () => {
	test("parses packets with correct gameId", () => {
		if (!recording) return;
		expect(packets.length).toBeGreaterThan(100);
		expect(packets[0].gameId).toBe("ac-evo");
	});

	test("car model resolved from graphics page", () => {
		if (!recording) return;
		// v0.6 puts car_model in GRAPHICS_EVO (char[33] at offset 3086), not STATIC
		expect(carModel).toBeTruthy();
		expect(carModel!.length).toBeGreaterThan(3);
	});

	test("static page may be empty in solo sessions — that's expected", () => {
		if (!recording) return;
		// Time attack / free practice leaves STATIC_EVO largely unpopulated.
		// Track name comes from the pipeline's track ordinal lookup, not static.
		// Just assert we don't throw — null is acceptable.
		expect(trackName === null || typeof trackName === "string").toBe(true);
	});

	test("physics: speed, rpm, gear all live and plausible", () => {
		if (!recording) return;
		const maxSpeed = Math.max(...packets.map((p) => p.Speed));
		const maxRpm = Math.max(...packets.map((p) => p.CurrentEngineRpm));
		const gears = new Set(packets.map((p) => p.Gear));
		// Speed in m/s — GT3 easily exceeds 40 m/s (144 km/h)
		expect(maxSpeed).toBeGreaterThan(30);
		expect(maxRpm).toBeGreaterThan(4000);
		expect(maxRpm).toBeLessThan(12000);
		expect(gears.size).toBeGreaterThan(2);
	});

	test("tire pressures and temps populated", () => {
		if (!recording) return;
		const movingPacket = packets.find((p) => p.Speed > 13);
		expect(movingPacket).toBeDefined();
		expect(movingPacket!.TirePressureFrontLeft).toBeGreaterThan(15);
		expect(movingPacket!.TirePressureFrontLeft).toBeLessThan(50);
		expect(movingPacket!.TireTempFL).toBeGreaterThan(20);
		expect(movingPacket!.TireCarcassTempFL).toBeGreaterThan(20);
		expect(movingPacket!.TireSurfaceTempInnerFL).toBeGreaterThan(20);
		expect(movingPacket!.TireSurfaceTempMiddleFL).toBeGreaterThan(20);
		expect(movingPacket!.TireSurfaceTempOuterFL).toBeGreaterThan(20);
		const corneringPacket = packets.find((p) =>
			p.Speed > 13 &&
			Math.abs((p.TireSurfaceTempInnerFL ?? 0) - (p.TireSurfaceTempOuterFL ?? 0)) > 2
		);
		expect(corneringPacket).toBeDefined();
		expect(corneringPacket!.TireTempFL).toBe(corneringPacket!.TireSurfaceTempMiddleFL!);
		expect(corneringPacket!.TireTempFL).not.toBe(corneringPacket!.TireCarcassTempFL);
	});

	test("lap timing: current_lap_time_ms ticks up during a lap", () => {
		if (!recording) return;
		// CurrentLap is derived from current_lap_time_ms (offset 188) / 1000
		const lapTimes = packets.map((p) => p.CurrentLap).filter((t) => t > 0);
		expect(lapTimes.length).toBeGreaterThan(100);
		// Max current lap time should be at least 30s (a real lap)
		expect(Math.max(...lapTimes)).toBeGreaterThan(30);
	});

	test("npos (normalized track position) ramps 0→1", () => {
		if (!recording) return;
		const nposValues = packets
			.map((p) => p.acc?.acEvo?.normalizedCarPosition)
			.filter((v): v is number => typeof v === "number" && v > 0);
		expect(nposValues.length).toBeGreaterThan(100);
		const maxNpos = Math.max(...nposValues);
		expect(maxNpos).toBeGreaterThan(0.5); // driver got at least halfway round a lap
		expect(maxNpos).toBeLessThanOrEqual(1.0);
	});

	test("status is AC_LIVE (2) during recorded session", () => {
		if (!recording) return;
		// IsRaceOn=1 is derived from status===2 in parser
		const liveCount = packets.filter((p) => p.IsRaceOn === 1).length;
		// Majority of recorded frames should be live
		expect(liveCount / packets.length).toBeGreaterThan(0.5);
	});

	test("steering sign matches Brands Hatch GP corner directions", () => {
		if (!recording) return;
		// This recording is Brands Hatch GP (3.9 km lap, same world bounds as the
		// ACC brands_hatch capture). Windows are npos ranges of sustained steering.
		const corners = [
			{ name: "Paddock Hill Bend", from: 0.035, to: 0.09, direction: "right" },
			{ name: "Druids", from: 0.145, to: 0.165, direction: "right" },
			{ name: "Surtees", from: 0.3, to: 0.315, direction: "left" },
			{ name: "Westfield Bend", from: 0.592, to: 0.608, direction: "right" },
			{ name: "Stirling's Bend", from: 0.76, to: 0.78, direction: "left" },
		] as const;
		const positive = packets.find((p) => p.nativeInputs)?.nativeInputs?.steeringPositive;
		expect(positive).toBe("right");
		for (const corner of corners) {
			const inCorner = packets.filter((p) => {
				const npos = p.acc?.acEvo?.normalizedCarPosition ?? NaN;
				return p.Speed > 10 && npos >= corner.from && npos <= corner.to;
			});
			expect(inCorner.length).toBeGreaterThan(50);
			const native = inCorner.reduce((sum, p) => sum + p.nativeInputs!.steering, 0) / inCorner.length;
			const canonical = inCorner.reduce((sum, p) => sum + p.Steer, 0) / inCorner.length;
			const expected = corner.direction === positive ? 1 : -1;
			expect({ corner: corner.name, native: Math.sign(native) }).toEqual({ corner: corner.name, native: expected });
			// Canonical Steer is right-positive for every game.
			expect({ corner: corner.name, canonical: Math.sign(canonical) }).toEqual({ corner: corner.name, canonical: corner.direction === "right" ? 1 : -1 });
		}
	});

	test("compact replay retains AC Evo track-limits classification", async () => {
		if (!recording) return;
		const cache = createAcEvoParserCache();
		const db = new CapturingDbAdapter();
		const detector = new LapDetectorAcEvo({ db });
		for (const frame of readKunosFramesOnce(recording)) {
			const packet = parseAcEvoLapIndex(frame.physics, frame.graphics, frame.staticData, cache);
			// Compact projection supplies fields consumed by lap detection, not full live telemetry.
			if (packet) await detector.feed(packet as unknown as TelemetryPacket);
		}
		await detector.flushIncompleteLap();
		expect(db.laps.map(({ isValid, invalidReason }) => ({ isValid, invalidReason }))).toEqual([
			{ isValid: false, invalidReason: "track limits" },
			{ isValid: false, invalidReason: "track limits" },
			{ isValid: false, invalidReason: "incomplete" },
		]);
		expect(db.laps[0].classification).toBe("out_lap");
	}, 120_000);

	// This recording holds three laps and no clean one: a garage-start outlap
	// with a native track-limits cut, a flying lap the driver threw away (speed
	// collapses 46 → 8 km/h at 25.6s and AC Evo clears `is_valid_lap` for
	// 4825 consecutive frames), then a lap cut short when the recorder stopped.
	// The assertions retain each category and the native invalidity separately.
	test("lap detection: outlap, a thrown-away flying lap, incomplete final lap", () => {
		if (!recording) return;
		// Log what we got for debugging
		for (const l of laps) console.log(`  ${describeLap(l)}`);

		expect(laps.length).toBe(3);

		// Lap 1: pit classification does not hide a sustained native validity drop.
		expect(laps[0].classification).toBe("out_lap");
		expect(laps[0].invalidReason).toBe("track limits");
		expect(laps[0].isValid).toBe(false);
		const outlapPackets = laps[0].packets;
		expect(outlapPackets[0].acc?.pitStatus).not.toBe("out");
		expect(outlapPackets[0].acc?.isValidLap).toBe(true);
		const outlapCut = outlapPackets.findIndex((packet) => packet.acc?.isValidLap === false);
		expect(outlapCut).toBe(1311);
		expect(longestNativeInvalidRun(outlapPackets)).toBe(5553);

		// Lap 2: a real flying lap, invalidated on track rather than by pit contact.
		const flying = laps[1];
		expect(flying.invalidReason).toBe("track limits");
		expect(flying.isValid).toBe(false);
		// Native validity drops during the lap, rather than arriving invalid.
		const flyingPackets = flying.packets ?? [];
		expect(flyingPackets[0].acc?.isValidLap).toBe(true);
		const cutIdx = flyingPackets.findIndex((p) => p.acc?.isValidLap === false);
		expect(cutIdx).toBe(1609);
		expect(longestNativeInvalidRun(flyingPackets)).toBe(4825);
		// The car really did leave the track: speed collapses across the cut.
		expect(flyingPackets[cutIdx].Speed).toBeLessThan(flyingPackets[cutIdx - 600].Speed / 2);

		// Both complete laps must still be timed and sectored like real laps.
		for (const l of [laps[0], flying]) {
			// GT3 lap at any real circuit: 60-180s
			expect(l.lapTime).toBeGreaterThan(60);
			expect(l.lapTime).toBeLessThan(180);
			assertValidLapHasSectors(l);
			expect(l.sectors).toHaveLength(3);
		}

		// Final lap: recording stopped mid-lap
		const last = laps[laps.length - 1];
		expect(last.isValid).toBe(false);
		expect(last.invalidReason).toBe("incomplete");
	});

	test("the insights of a track-limits lap name the corners where the car left the track", async () => {
		const state = acEvoServerAdapter.createParserState!();
		const capture = gunzipSync(readFileSync("packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz"));
		const recorded: TelemetryPacket[] = [];
		for (const record of iterateSessionCaptureRecords(capture)) {
			const packet = record.kind === "frame" ? acEvoServerAdapter.tryParse(record.frame, state) : null;
			if (packet) recorded.push(packet);
		}
		const db = new CapturingDbAdapter();
		const detector = new LapDetectorAcEvo({ db });
		for (const packet of recorded) await detector.feed(packet);
		await detector.flushIncompleteLap();
		const lap = db.laps.find(({ invalidReason }) => invalidReason === "track limits")!;
		const lapPackets = recorded.filter(({ LapNumber }) => LapNumber === lap.lapNumber);
		const insights = runInsightScan(lapPackets, "ac-evo", resolveLapAnalysisContext("ac-evo", lapPackets[0].trackId, lapPackets));
		expect(insights.find(({ label }) => label === "Wheels Off Track")?.detail).toBe(
			"The car left the track 3 times: Paddock Hill Bend (4.9s), Westfield Bend (1.3s), Stirling's Bend (2.5s). Most games invalidate the lap for this.",
		);
	}, 60_000);

	test("stored lap time matches game's last_laptime_ms at lap transition", () => {
		if (!recording) return;
		// For each completed lap, the *next* lap's first packet carries the game's
		// authoritative last_laptime_ms (already in packet.LastLap, seconds).
		// Our pipeline should store that same value — not the overshoot from
		// peak CurrentLap on the previous lap.
		for (let k = 0; k < laps.length - 1; k++) {
			const lap = laps[k];
			const nextLap = laps[k + 1];
			if (nextLap.packets.length === 0) continue;

			const firstPkt = nextLap.packets[0];
			const gameLastLapMs = Math.round(firstPkt.LastLap * 1000);
			const storedMs = Math.round(lap.lapTime * 1000);

			// Max CurrentLap on the previous lap shows sampling overshoot
			const maxCurrentLapMs = Math.round(
				Math.max(...lap.packets.map((p) => p.CurrentLap)) * 1000,
			);

			console.log(
				`  lap ${lap.lapNumber}: stored=${storedMs}ms gameLastT=${gameLastLapMs}ms ` +
					`peakCurT=${maxCurrentLapMs}ms (overshoot=${maxCurrentLapMs - gameLastLapMs}ms)`,
			);

			// Skip bogus game values (0 or INT32 sentinel)
			if (gameLastLapMs <= 0 || gameLastLapMs > 1000 * 60 * 10) continue;

			// Stored lap time must match game's authoritative value exactly (ms precision)
			expect(storedMs).toBe(gameLastLapMs);
		}
	});

	// Sector splitting is driven by distance fractions and packet timestamps, so
	// it is orthogonal to lap validity — assert it on every lap the driver
	// actually completed. (This recording has no clean lap; see above.)
	test("sector times align with track's s1/s2 fractions and sum exactly", () => {
		if (!recording) return;
		const completeLaps = laps.filter((l) => l.sectors && l.invalidReason !== "incomplete");
		expect(completeLaps.length).toBeGreaterThanOrEqual(1);

		for (const l of completeLaps) {
			const s = l.sectors!;

			// Strict sum: stored lap time and sector sum both derive from the same
			// packet timestamps, so they must match at ms precision.
			const sumMs = Math.round(s.reduce((sum, time) => sum + time, 0) * 1000);
			const lapMs = Math.round(l.lapTime * 1000);
			expect(sumMs).toBe(lapMs);

			// Compare measured time-fractions against the track's distance-fractions.
			// Time and distance diverge due to speed profile (slow corners inflate
			// time in one sector), so allow a wide ±0.12 absolute tolerance. This
			// still catches a collapsed/miscomputed boundary (e.g. s1 taking 80% of
			// lap time when the split is at 31% of distance).
			const meta = resolveTrack("ac-evo", l.packets[0].trackId).sectors;
			const s1Frac = s[0] / l.lapTime;
			const s12Frac = (s[0] + s[1]) / l.lapTime;
			expect(Math.abs(s1Frac - meta.s1End)).toBeLessThan(0.12);
			expect(Math.abs(s12Frac - meta.s2End)).toBeLessThan(0.12);
		}

		// Consistency across laps: same sector should not vary by more than
		// 10s (catches a bad boundary/reset on one lap).
		if (completeLaps.length >= 2) {
			const sectorCount = completeLaps[0].sectors!.length;
			for (let sectorIndex = 0; sectorIndex < sectorCount; sectorIndex++) {
				const values = completeLaps.map((l) => l.sectors![sectorIndex]);
				const spread = Math.max(...values) - Math.min(...values);
				expect(spread).toBeLessThan(10);
			}
		}
	});
});
