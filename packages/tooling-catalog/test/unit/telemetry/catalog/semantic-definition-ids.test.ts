import { expect, test } from "bun:test";
import { EXTENSION_ALIASES } from "@raceiq/tooling-catalog/catalog/extension-metadata";
import { SEMANTIC_DEFINITIONS_COMPETITOR } from "@raceiq/tooling-catalog/catalog/semantic-definitions-competitor";
import { SEMANTIC_DEFINITIONS_EXTENDED } from "@raceiq/tooling-catalog/catalog/semantic-definitions-extended";
import { SEMANTIC_DEFINITIONS_LIVE } from "@raceiq/tooling-catalog/catalog/semantic-definitions-live";

test("every semantic id is defined in exactly one definition module", () => {
  const modules = [SEMANTIC_DEFINITIONS_COMPETITOR, SEMANTIC_DEFINITIONS_LIVE, SEMANTIC_DEFINITIONS_EXTENDED];
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const definitions of modules) {
    for (const id of Object.keys(definitions)) {
      if (seen.has(id)) duplicates.push(id);
      seen.add(id);
    }
  }
  expect(duplicates).toEqual([]);
});

test("F1 grid posX maps to the metres competitor position semantic", () => {
  const id = EXTENSION_ALIASES["f1.grid[].posX"];
  expect(id).toBe("motion.competitor.position-x");
  expect(SEMANTIC_DEFINITIONS_EXTENDED[id!]?.canonicalUnit).toBe("m");
});
