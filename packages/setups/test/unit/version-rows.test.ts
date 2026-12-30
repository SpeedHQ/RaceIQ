import { expect, test } from "bun:test";
import { versionParents, versionRows } from "../../ui/tunes/experiment/version-graph-model";
import { version } from "../support/experiment-start";

const v = (id: number, parentVersionId: number | null) => version({ id, version: id, label: `v${id}`, parentVersionId });
const rows = (tests: ReturnType<typeof v>[], head: number | null) => versionRows(tests, head).map(({ version: { id }, level, link }) => `${id}:${level}:${link}`);

test("the line to the active version stays on its level and other versions branch off", () => {
  const tests = [v(1, null), v(2, 1), v(3, 1), v(4, 2)];
  expect(rows(tests, 4)).toEqual(["1:0:root", "3:1:branch", "2:0:line", "4:0:line"]);
  expect(rows(tests, null)).toEqual(["1:0:root", "2:1:branch", "4:1:line", "3:0:line"]);
  expect(versionParents(tests, tests[3]!).map(({ id }) => id)).toEqual([2, 1]);
});

test("versions that point at each other are listed once and end the chain", () => {
  const loop = [v(1, 2), v(2, 1)];
  expect(rows(loop, 1)).toHaveLength(2);
  expect(versionParents(loop, loop[0]!).map(({ id }) => id)).toEqual([2]);
});
