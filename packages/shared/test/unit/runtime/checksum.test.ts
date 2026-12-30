import { expect, test } from "bun:test";
import { checksum, RunningChecksum } from "@raceiq/shared/platform/runtime/checksum";

const running = (...items: string[]) => items.reduce((sum, item) => sum.update(item), new RunningChecksum()).digest();

test("the checksum stays XXH3-64, because LMU recordings store it", () => {
  expect(checksum(new Uint8Array())).toBe(0x2d06800538d394c2n);
  expect(checksum(new TextEncoder().encode("RaceIQ"))).toBe(checksum("RaceIQ"));
});

test("a running checksum changes with the content, order and boundaries of its items", () => {
  expect(running("ab", "c")).toBe(running("ab", "c"));
  for (const other of [["ab", "d"], ["c", "ab"], ["a", "bc"], ["ab"], ["ab", "c", ""]]) expect(running(...other)).not.toBe(running("ab", "c"));
});

test("a running checksum keeps all 64 bits of what came before", () => {
  const seen = new Map<bigint, string>();
  let pairs = 0;
  for (let i = 0; i < 300_000; i++) {
    const item = String(i);
    const low = running(item) & 0xffff_ffffn;
    const earlier = seen.get(low);
    if (earlier === undefined) {
      seen.set(low, item);
      continue;
    }
    pairs++;
    expect(running(earlier, "next")).not.toBe(running(item, "next"));
  }
  expect(pairs).toBeGreaterThan(0);
});
