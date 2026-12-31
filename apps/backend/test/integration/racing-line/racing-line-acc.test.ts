import { afterAll, beforeAll, expect, test } from "bun:test";
import { getLapRacingLine, importRacingLineFixture, pollRacingLine, runRacingLineBuildsInline, type ImportedFixture } from "../../support/racing-line-fixtures";

runRacingLineBuildsInline();

let fixture: ImportedFixture;

beforeAll(async () => { fixture = await importRacingLineFixture("acc"); });
afterAll(() => fixture.dispose());

test("recorded ACC laps build a personal line whose corner targets pair with the driven lap", async () => {
  const line = await pollRacingLine(fixture.gameId, fixture.trackId, fixture.carId);
  if (line.status !== "ready") throw new Error(`Expected a ready line, got ${JSON.stringify(line)}`);
  expect(line.line.points.length).toBeGreaterThan(100);
  expect(line.corners.length).toBeGreaterThan(5);
  const lap = await (await getLapRacingLine(fixture.gameId, line.basis.lapIds[0]!)).json() as { status: string; corners: { index: number }[] };
  expect(lap.status).toBe("ready");
  expect(lap.corners.map(({ index }) => index)).toEqual(line.corners.map(({ index }) => index));
});
