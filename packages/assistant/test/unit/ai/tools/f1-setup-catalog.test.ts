import { expect, test } from "bun:test";
import { normalizePacketSetup, topCatalogReferences } from "../../../../src/ai/f1-setup-catalog";

test("the driver's brake bias is compared with the community setup's front brake bias", () => {
  const [fastest] = topCatalogReferences("0", 1);
  const theirs = fastest!.setup.frontBrakeBias!;
  const current = normalizePacketSetup({ brakeBias: theirs + 2 });
  const [compared] = topCatalogReferences("0", 1, current);
  expect(current).toEqual({ frontBrakeBias: theirs + 2 });
  expect(compared!.delta).toEqual({ frontBrakeBias: -2 });
});
