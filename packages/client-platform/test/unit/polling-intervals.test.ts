import { describe, expect, test } from "bun:test";
import type { OpponentLapCatalog } from "@raceiq/lap-replay-contracts";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import { opponentCatalogRefetchInterval } from "@raceiq/client-platform/hooks/opponents";
import { pendingMetadataRefetchInterval } from "@raceiq/client-platform/hooks/session-queries";

describe("opponent catalog polling", () => {
  test.each<[OpponentLapCatalog["indexState"], number | false]>([
    ["waiting-finalization", false],
    ["queued", 2_000],
    ["building", 2_000],
    ["ready", false],
    ["failed", false],
    ["not-required", false],
  ])("%s polls %p", (indexState, interval) => {
    expect(opponentCatalogRefetchInterval({ indexState })).toBe(interval);
  });

  test("does not poll before the catalog loads", () => {
    expect(opponentCatalogRefetchInterval(undefined)).toBe(false);
  });
});

describe("pending metadata polling", () => {
  const ready: ProcessingMetadata = { state: "ready", stage: null, error: null };
  const queued: ProcessingMetadata = { state: "queued", stage: "capture", error: null };
  const processing: ProcessingMetadata = { state: "processing", stage: "opponent-index", error: null };
  const failed: ProcessingMetadata = { state: "failed", stage: "capture", error: "Preparation failed" };

  test.each<[string, ProcessingMetadata]>([["queued", queued], ["processing", processing]])("polls while a visible row is %s", (_label, pending) => {
    expect(pendingMetadataRefetchInterval([{ processing: ready }, { processing: pending }], true)).toBe(2_000);
  });

  test("stops while the tab is hidden", () => {
    expect(pendingMetadataRefetchInterval([{ processing: queued }], false)).toBe(false);
  });

  test("ready and failed rows wait for an explicit refresh", () => {
    expect(pendingMetadataRefetchInterval([{ processing: ready }, { processing: failed }], true)).toBe(false);
  });

  test("does not poll before the list loads", () => {
    expect(pendingMetadataRefetchInterval(undefined, true)).toBe(false);
  });
});
