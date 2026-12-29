import { describe, expect, test } from "bun:test";
import type { OpponentLapCatalog } from "@raceiq/lap-replay-contracts";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { opponentStandings } from "../../ui/opponents";

const lap = (opponentLapId: string, value: number | null, validity = "unknown") => ({
  opponentLapId, validity, sectors: [], lapTime: value === null ? { state: "missing", value: null } : { state: "ok", value },
});
const driver = (opponentSessionId: string, className: string, lapIds: string[]) => ({ opponentSessionId, className, lapIds });
const session = { bestLapTime: 95 } as SessionMeta;
const catalogOf = (sessions: unknown[], laps: unknown[]) => ({ sessions, laps }) as unknown as OpponentLapCatalog;

const catalog = catalogOf(
  [driver("untimed", "GT3", ["u1"]), driver("slow", "GT3", ["s1", "s2"]), driver("fast", "Hyper", ["f1"])],
  [lap("u1", null), lap("s1", 80, "invalid"), lap("s2", 100), lap("f1", 90)],
);
const order = (className: string | null) => opponentStandings(catalog, session, [], className).map(({ opponent, time }) => [opponent?.opponentSessionId ?? "player", time]);

describe("opponent standings", () => {
  test("ranks the player among opponents by best lap that counts, untimed drivers last", () => {
    expect(order(null)).toEqual([["fast", 90], ["player", 95], ["slow", 100], ["untimed", null]]);
  });
  test("a class filter leaves out other classes and the player", () => {
    expect(order("GT3")).toEqual([["slow", 100], ["untimed", null]]);
  });
  test("the player is left out when no opponent has a time to compare with", () => {
    const untimed = catalogOf([driver("untimed", "GT3", ["u1"])], [lap("u1", null)]);
    expect(opponentStandings(untimed, session, [], null).map(({ opponent }) => opponent?.opponentSessionId)).toEqual(["untimed"]);
  });
});
