import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { SessionOpponentRecords } from "../../ui/SessionOpponentRecords";
import { lapMeta, renderAt, sessionMeta } from "../support/sessions-page";

const ResizeObserverBefore = globalThis.ResizeObserver;
beforeEach(() => {
  // happy-dom has no layout; opponents load only once their section has a size.
  globalThis.ResizeObserver = class {
    constructor(private readonly report: ResizeObserverCallback) {}
    observe() { this.report([{ contentRect: { width: 800, height: 400 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  globalThis.ResizeObserver = ResizeObserverBefore;
  sessionStorage.clear();
  mock.restore();
});

const driver = (vehicleId: number, driverName: string, lapId: string) =>
  ({ opponentSessionId: `v${vehicleId}`, sessionKey: "race", vehicleId, incarnation: 1, driverName, carName: "Ferrari 499P", className: "HYPERCAR", lapIds: [lapId] });
const lap = (opponentLapId: string) =>
  ({ opponentLapId, lapNumber: 3, coverage: "complete", validity: "unknown", lapTime: { state: "missing", value: null }, sectors: [], comparableSemanticIds: ["motion.speed"], mode: "telemetry", reasons: [] });
const CATALOG = {
  playerLapId: 7, sourceRevision: "r1", opponentRetention: "retained", opponentAvailability: "complete", indexState: "ready",
  sessions: [driver(16, "First opponent", "a"), driver(17, "Second opponent", "b")], laps: [lap("a"), lap("b")],
};

test("coming back from an opponent replay shows the same opponent still open", async () => {
  answerRequests({ "GET /api/laps/7/opponent-laps": CATALOG });
  const session = sessionMeta(3, { gameId: "lmu" });
  const open = () => renderAt("/lmu/sessions", <SessionOpponentRecords session={session} laps={[lapMeta(7, 3)]} enabled />, "lmu");
  const openRows = async () => {
    await screen.findAllByTestId("opponent-session");
    return screen.getAllByTestId("opponent-session").filter((row) => within(row).getAllByRole("button")[0]!.getAttribute("aria-expanded") === "true").map((row) => row.querySelector("strong")!.textContent);
  };

  const before = await open();
  expect(await openRows()).toEqual([]);
  await before.user.click(screen.getByRole("button", { name: "1 lap Second opponent" }));
  await before.user.click(screen.getByRole("button", { name: "Replay Second opponent 3" }));
  await waitFor(() => expect(before.address()).toContain("/lmu/sessions/3/replay/7"));
  before.unmount();

  const back = await open();
  expect(await openRows()).toEqual(["Second opponent"]);
  back.unmount();
});
