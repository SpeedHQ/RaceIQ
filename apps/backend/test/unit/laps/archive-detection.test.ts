import { createZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { describe, expect, test } from "bun:test";
import { encodeMetaFrame } from "@raceiq/capture-formats/session/framing";
import { detectLapsZip, importLapsZip } from "../../../src/laps/archive";
import { getAllAcEvoCars } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";

describe("detectLapsZip", () => {
  test("rejects arbitrary ZIP content as a RaceIQ archive", async () => {
    const result = await detectLapsZip(await createZip({ "readme.txt": new TextEncoder().encode("not telemetry") }));

    expect(result.isRaceIqArchive).toBe(false);
    expect(result.captureCount).toBe(0);
    expect(result.gameIds).toEqual([]);
  });

  test("recognizes manifest-backed MoTeC source members", async () => {
    const member = "acc-barcelona-session42.motec.zip";
    const nested = await createZip({ "session.ld": new Uint8Array([1]), "session.ldx": new Uint8Array([2]) });
    const manifest = {
      version: 4,
      exportedAt: "2026-01-01T00:00:00.000Z",
      entries: [{
        file: member,
        gameId: "acc",
        sessionId: 42,
        carId: "1",
        trackId: "2",
        carName: "Car",
        trackName: "Track",
        createdAt: "2026-01-01",
        laps: [],
      }],
    };
    const result = await detectLapsZip(await createZip({
      [member]: nested,
      "manifest.json": new TextEncoder().encode(JSON.stringify(manifest)),
    }));

    expect(result.isRaceIqArchive).toBe(true);
    expect(result.captureCount).toBe(1);
    expect(result.gameIds).toEqual(["acc"]);
  });

  test.each([
    ["valid", false, false],
    ["missing", true, false],
    ["unknown", true, false],
    ["unsupported game", true, true],
  ])("reports %s MoTeC identities for manual assignment", async (kind, needsAssignment, unsupported) => {
    const file = "ac-evo-session42.motec.zip";
    const carId = getAllAcEvoCars()[0]!.id;
    const entry = {
      file, gameId: kind === "unsupported game" ? "unsupported" : "ac-evo",
      ...(kind === "missing" ? {} : { carId: kind === "unknown" ? "unknown-car" : carId }),
      trackId: '["Brands Hatch","GP"]',
    };
    const result = await detectLapsZip(await createZip({
      [file]: await createZip({ "source.ld": new Uint8Array([1]) }),
      "manifest.json": new TextEncoder().encode(JSON.stringify({ version: 4, entries: [entry] })),
    }));
    expect(result.missingMotecIdentities).toEqual(needsAssignment ? [{
      file,
      gameId: unsupported ? null : "ac-evo",
      carId: null,
      trackId: unsupported ? null : '["Brands Hatch","GP"]',
      unsupported,
    }] : []);
  });
});

describe("importLapsZip", () => {
  const archive = (members: Record<string, Uint8Array>, entries: object[]) => createZip({
    ...members,
    "manifest.json": new TextEncoder().encode(JSON.stringify({ version: 4, entries })),
  });
  const capture = new Uint8Array(encodeMetaFrame());

  test("reports each recording it cannot import and why", async () => {
    const result = await importLapsZip(await archive({
      "lmu-a.bin": capture,
      "mystery.bin": capture,
      "race.ibt": new Uint8Array([1]),
      "source.motec.zip": new Uint8Array([1]),
    }, [
      { file: "lmu-a.bin", gameId: "lmu", opponentCompanionFile: "lmu-a.opponents.bin.gz", laps: [] },
      { file: "race.ibt", gameId: "acc", laps: [] },
    ]));

    expect(result).toEqual({
      imported: 0,
      skipped: 4,
      laps: [],
      errors: [
        "lmu-a.bin: Retained archive opponent companion member is missing",
        "mystery.bin: could not determine which game this capture came from",
        "race.ibt: IBT manifest metadata must identify iRacing",
        "source.motec.zip: missing MoTeC manifest metadata",
      ],
    });
  });

  test("rejects an archive without recordings", async () => {
    await expect(importLapsZip(await archive({}, []))).rejects.toThrow(
      "Zip contains no session captures (.bin/.bin.gz/.motec.zip/.ibt). Exports from an older RaceIQ version can't be imported.",
    );
  });

  const companion = "lmu-a.opponents.bin.gz";
  const lmuEntry = { file: "lmu-a.bin", gameId: "lmu", opponentCompanionFile: companion, laps: [] };
  test.each([
    ["removed opponents", [{ ...lmuEntry, opponentRetention: "removed" }], "Player-only LMU archive cannot include an opponent companion"],
    ["opponents that were not recorded", [{ ...lmuEntry, opponentRetention: "not-recorded" }], "Player-only LMU archive cannot include an opponent companion"],
    ["another game", [{ ...lmuEntry, gameId: "acc" }], "Archive has multiply-owned or invalid opponent companion"],
    ["a missing recording", [{ ...lmuEntry, file: "lmu-gone.bin" }], "Archive has multiply-owned or invalid opponent companion"],
    ["two recordings", [lmuEntry, { ...lmuEntry, file: "lmu-b.bin" }], "Archive has multiply-owned or invalid opponent companion"],
    ["an unexpected file name", [{ ...lmuEntry, opponentCompanionFile: "lmu-b.bin" }], "Archive has multiply-owned or invalid opponent companion"],
    ["no recording", [], "Archive contains an unassociated opponent companion"],
  ])("rejects opponent data that belongs to %s", async (_owner, entries, message) => {
    const zip = await archive({ "lmu-a.bin": capture, "lmu-b.bin": capture, [companion]: new Uint8Array([1]) }, entries);
    await expect(importLapsZip(zip)).rejects.toThrow(message);
  });
});
