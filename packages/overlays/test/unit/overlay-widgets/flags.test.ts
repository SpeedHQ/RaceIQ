import { describe, expect, it } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { decodeF1Flags, decodeIracingSessionFlags, decodeLmuFlags, decodeTextFlag, projectFlags } from "../../../ui/lib/overlay-widgets/flags";

function build(game: GameId, defs: { id: string; status?: "direct" | "unavailable" }[], values: unknown[]) {
  const schema: LiveTelemetrySchemaMessageV1 = {
    type: "telemetry-schema", protocolVersion: 1, schemaId: "s", simulator: game, catalogVersion: "v", catalogHash: "h", catalogSchemaVersion: "1",
    parserVersion: "p", resolverVersion: "r", derivationVersion: "d",
    definitions: defs.map((d) => ({ semanticId: d.id, unit: null, mappingStatus: d.status ?? "direct", schemaVersion: "1", limitations: [] })),
  };
  const frame: LiveTelemetryFrameMessageV1 = {
    type: "telemetry-frame", protocolVersion: 1, schemaId: "s", streamId: "st", sessionId: 1, sequence: 1,
    observedAt: { domain: "session", milliseconds: 1 }, receivedAtMs: 1, values: values as never[], context: {},
  };
  return projectFlags(schema, frame);
}

describe("flag decoders", () => {
  it("decodes ACC and AC Evo text names", () => {
    expect(decodeTextFlag("yellow")).toEqual(["yellow"]);
    expect(decodeTextFlag("black_white")).toEqual(["black_white"]);
    expect(decodeTextFlag("none")).toEqual([]);
    expect(decodeTextFlag("unheard-of")).toBeUndefined();
    expect(decodeTextFlag(3)).toBeUndefined();
  });

  it("decodes F1 FIA flags and safety car status, highest priority first", () => {
    expect(decodeF1Flags(3, 0)).toEqual(["yellow"]);
    expect(decodeF1Flags(2, 1)).toEqual(["safety_car", "blue"]);
    expect(decodeF1Flags(0, 2)).toEqual(["virtual_safety_car"]);
    expect(decodeF1Flags(-1, 0)).toEqual([]);
    expect(decodeF1Flags(1, 3)).toEqual(["formation_lap", "green"]);
    expect(decodeF1Flags(undefined, undefined)).toBeUndefined();
  });

  it("decodes the irsdk_Flags bitfield", () => {
    expect(decodeIracingSessionFlags(0x4)).toEqual(["green"]);
    expect(decodeIracingSessionFlags(0x8 | 0x20)).toEqual(["yellow", "blue"]);
    expect(decodeIracingSessionFlags(0x100)).toEqual(["yellow"]);
    expect(decodeIracingSessionFlags(0x10 | 0x1)).toEqual(["red", "checkered"]);
    expect(decodeIracingSessionFlags(0x4000 | 0x40)).toEqual(["debris", "caution"]);
    expect(decodeIracingSessionFlags(0x10000 | 0x4)).toEqual(["black", "green"]);
    expect(decodeIracingSessionFlags(0x00020000)).toEqual(["disqualify"]);
    // Start-light bits (0x10000000..0x80000000) are not flags the widget shows.
    expect(decodeIracingSessionFlags(0x80000000 + 0x4)).toEqual(["green"]);
    expect(decodeIracingSessionFlags(0)).toEqual([]);
    expect(decodeIracingSessionFlags(-1)).toBeUndefined();
  });
});

describe("LMU flags", () => {
  const lmu = (overrides: Partial<Parameters<typeof decodeLmuFlags>[0]>) =>
    decodeLmuFlags({ yellowState: "0", sectorFlags: [11, 1, 11], currentSector: 0, primary: "0", ...overrides });

  it("shows a local yellow only in the driver's current sector", () => {
    expect(lmu({})).toEqual(["green"]);
    expect(lmu({ currentSector: 1 })).toEqual(["yellow"]);
    expect(lmu({ currentSector: 2 })).toEqual(["green"]);
  });

  it("shows full-course yellow and race halt in every sector, above a blue flag", () => {
    expect(lmu({ yellowState: "3" })).toEqual(["yellow"]);
    expect(lmu({ yellowState: "7" })).toEqual(["red"]);
    expect(lmu({ primary: "6" })).toEqual(["blue"]);
    expect(lmu({ currentSector: 1, primary: "6" })).toEqual(["yellow", "blue"]);
  });

  it("stays unknown when no channel has a value", () => {
    expect(decodeLmuFlags({ yellowState: null, sectorFlags: null, currentSector: null, primary: null })).toBeUndefined();
  });
});

describe("projectFlags", () => {
  it("reads the LMU channels", () => {
    const defs = ["race.yellow-flag-state", "race.sector-flags", "timing.sector.current-index", "race.primary-flag"].map((id) => ({ id }));
    expect(build("lmu", defs, ["0", [11, 1, 11], 1, "0"])).toEqual({ state: "live", flags: ["yellow"] });
  });
  it("uses each game's own channel", () => {
    expect(build("acc", [{ id: "race.flag-status" }], ["blue"])).toEqual({ state: "live", flags: ["blue"] });
    expect(build("f1-2025", [{ id: "diagnostics.vehicle-fia-flags" }, { id: "race.safety-car-status" }], [3, 1])).toEqual({ state: "live", flags: ["safety_car", "yellow"] });
    expect(build("iracing", [{ id: "session.session-flags" }], [0x10])).toEqual({ state: "live", flags: ["red"] });
  });

  it("is unsupported when every flag channel is unavailable", () => {
    expect(build("fm-2023", [{ id: "race.flag-status", status: "unavailable" }, { id: "session.session-flags", status: "unavailable" }], [null, null])).toEqual({ state: "unsupported" });
    expect(build("fm-2023", [], [])).toEqual({ state: "unsupported" });
  });

  it("leaves flags undefined when the value is missing", () => {
    expect(build("acc", [{ id: "race.flag-status" }], [null])).toEqual({ state: "live", flags: undefined });
  });
});
