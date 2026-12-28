import { act, render, screen, userEvent } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { DevStateViewer } from "../../src/components/DevStateViewer";

afterEach(() => {
  if (telemetryStore.get().devStatePaused) telemetryStore.actions.toggleDevStatePause();
});

test("pausing keeps the shown server state until it is resumed", async () => {
  const user = userEvent.setup();
  const { container } = render(<DevStateViewer />);
  const receive = (marker: string) => act(() => telemetryStore.actions.setDevState({ marker }));
  const server = () => container.querySelector("pre")!.textContent;
  receive("before");
  await user.click(screen.getByRole("switch", { name: m.dev_state_pause() }));
  expect(screen.getByRole("switch", { name: m.dev_state_resume() }).getAttribute("aria-checked")).toBe("true");
  receive("while paused");
  expect(server()).toContain("before");
  await user.click(screen.getByRole("switch", { name: m.dev_state_resume() }));
  expect(screen.getByRole("switch", { name: m.dev_state_pause() }).getAttribute("aria-checked")).toBe("false");
  receive("after");
  expect(server()).toContain("after");
});
