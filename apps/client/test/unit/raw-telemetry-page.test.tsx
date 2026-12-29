import { act, answerRequests, render, screen, userEvent } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { devTelemetryStore } from "@raceiq/client-platform/stores/dev-telemetry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { RawTelemetryPage } from "../../src/components/RawTelemetryPage";

const receive = (packet: Partial<TelemetryPacket>) => act(() => devTelemetryStore.actions.setPacket(packet as TelemetryPacket));
const field = (container: HTMLElement, name: string) => container.querySelector(`[data-telemetry-field="${name}"]`)?.lastElementChild?.textContent;

afterEach(() => {
  mock.restore();
  devTelemetryStore.actions.clear();
});

for (const gameId of ["fm-2023", "ac-evo"] as const) {
  test(`${gameId}: asks for raw packets only while the page is open and follows each new one`, () => {
    const { container, unmount } = render(<RawTelemetryPage gameId={gameId} />);
    expect(devTelemetryStore.get().subscriptionWanted).toBe(true);
    expect(screen.getByText(m.rawtel_waiting())).toBeDefined();
    receive({ gameId, CurrentLap: 12.25 });
    expect(field(container, "CurrentLap")).toBe("12.250");
    receive({ gameId, CurrentLap: 12.5 });
    expect(field(container, "CurrentLap")).toBe("12.500");
    unmount();
    expect(devTelemetryStore.get().subscriptionWanted).toBe(false);
  });
}

test("a packet from another game is not shown as this game's data", () => {
  const { container } = render(<RawTelemetryPage gameId="fm-2023" />);
  receive({ gameId: "acc", CurrentLap: 12.25 });
  expect(field(container, "CurrentLap")).toBeUndefined();
  expect(screen.getByText(m.rawtel_waiting())).toBeDefined();
});

test("AC Evo shows the decoded fields, the offset check and the bytes of each memory page", async () => {
  const row = { offset: 4, type: "f32", hex: "00 00 80 3f", value: 1 };
  const base64 = (...bytes: number[]) => btoa(String.fromCharCode(...bytes));
  answerRequests({
    "GET /api/ac-evo/debug/raw": () => ({
      sizes: { physics: 800, graphics: 1588, staticData: 820 }, physics: { gas: 0.5 }, graphics: { packetId: 9 }, static_v06: { track: "Imola" }, static_legacy_wchar: { track: "I" },
    }),
    "GET /api/ac-evo/debug/verify": () => ({ physics: [{ ...row, field: "gas" }], graphics: [{ ...row, field: "packetId" }], static: [{ ...row, field: "sector" }] }),
    "GET /api/ac-evo/debug/hex": () => ({ physics: base64(1, 0, 0x41), graphics: base64(0xab, 0), staticData: base64(7), ts: 1 }),
  });
  const user = userEvent.setup();
  render(<RawTelemetryPage gameId="ac-evo" />);
  await user.click(screen.getByRole("button", { name: m.dev_struct_fields() }));
  expect(await screen.findByText("Page sizes: physics 800B, graphics 1588B, static 820B")).toBeDefined();
  expect(screen.getByText('"Imola"')).toBeDefined();
  await user.click(screen.getByRole("button", { name: m.dev_verify_fields() }));
  expect(await screen.findByText(/^Every field: our expected offset/)).toBeDefined();
  for (const name of ["gas", "packetId", "sector"]) expect(screen.getByText(name), name).toBeDefined();
  await user.click(screen.getByRole("button", { name: m.dev_raw_hex() }));
  expect(await screen.findByText(/^graphics: 2 bytes — 1 non-zero/)).toBeDefined();
  expect(screen.getByText("ab")).toBeDefined();
  await user.click(screen.getByRole("button", { name: "physics" }));
  expect(screen.getByText(/^physics: 3 bytes — 2 non-zero/)).toBeDefined();
  expect(screen.getByText("0000").parentElement!.lastElementChild!.textContent).toBe("..A");
  await user.click(screen.getByRole("button", { name: "staticData" }));
  expect(screen.getByText(/^staticData: 1 bytes — 1 non-zero/)).toBeDefined();
});

test("AC Evo says when its memory cannot be read", async () => {
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => Response.json({ error: "not running" }, { status: 503 }), { preconnect: fetch.preconnect }));
  const user = userEvent.setup();
  render(<RawTelemetryPage gameId="ac-evo" />);
  await user.click(screen.getByRole("button", { name: m.dev_verify_fields() }));
  expect(await screen.findByText("Error: Error: 503")).toBeDefined();
});
