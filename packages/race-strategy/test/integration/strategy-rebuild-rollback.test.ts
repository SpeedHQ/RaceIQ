import { expect, test } from "bun:test";
import { z } from "zod";
import { ingestNativeRun } from "../e2e/native-source";
import { measuredLap, strategyApi, waitForCompletedLaps } from "../support/live-session";
import { waitForPublishedLaps, withStrategyServer } from "../support/server";

test("a reprocess that fails to store strategy evidence changes nothing, and the next one repairs laps, track and versions", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime);
  await ingestNativeRun({ carId: 642, laps: [measuredLap, measuredLap, measuredLap] }, runtime.udpPort);
  const { id } = await api.newestSession(642);
  await waitForCompletedLaps(api, id, 3);
  await ingestNativeRun({ carId: 639, timestampMs: 200_000, laps: [] }, runtime.udpPort);
  await waitForPublishedLaps(runtime, id, 3);
  await runtime.restart();
  await runtime.waitForStrategyBackfill();
  const stored = async () => ({
    session: await runtime.databaseStatement("SELECT car_id,track_id,raw_file,lap_detector_version,catalog_version,catalog_hash,catalog_schema_version,parser_version,resolver_version,derivation_version,capture_layout_version,capture_manifest_file,capture_archive_file FROM sessions WHERE id=?", [id]),
    laps: await runtime.databaseStatement("SELECT * FROM laps WHERE session_id=? ORDER BY id", [id]),
    stints: await runtime.databaseStatement("SELECT * FROM strategy_stints WHERE session_id=? ORDER BY id", [id]),
    contributions: await runtime.databaseStatement("SELECT * FROM strategy_lap_metrics WHERE session_id=? ORDER BY lap_id", [id]),
    estimates: await api.estimates(id),
  });

  for (const wrongTrack of [false, true]) {
    // Without its byte offset the last lap has to be deleted and inserted again.
    await runtime.databaseStatement("UPDATE laps SET raw_byte_offset=NULL WHERE id=(SELECT MAX(id) FROM laps WHERE session_id=?)", [id], true);
    await runtime.databaseStatement("UPDATE sessions SET lap_detector_version='pre-atomic-rebuild' WHERE id=?", [id], true);
    if (wrongTrack) await runtime.databaseStatement("UPDATE sessions SET track_id='6' WHERE id=?", [id], true);
    const before = await stored();
    await runtime.setPersistenceFailure(true);
    const failed = await api.reprocess(id);
    expect(failed.status, failed.text).toBe(500);
    expect(await stored()).toEqual(before);
    await runtime.setPersistenceFailure(false);
    const recovered = await api.reprocess(id);
    expect(recovered.ok, recovered.text).toBe(true);
    const after = await stored();
    const [session] = z.array(z.object({ track_id: z.string(), lap_detector_version: z.string() })).parse(after.session);
    expect(session!.track_id).toBe("5");
    expect(session!.lap_detector_version).not.toBe("pre-atomic-rebuild");
    expect(await api.completedLaps(id)).toBe(3);
    expect(after.estimates).toEqual(before.estimates);
  }
}), 60_000);
