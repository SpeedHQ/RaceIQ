import { screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { openScene, PERSONAL_LINE } from "../support/scene-page";

beforeEach(() => localStorage.clear());
afterEach(() => mock.restore());

const distance = () => Number(document.querySelector<HTMLElement>("[data-spectate-playback]")!.dataset.aDistance);

test("the Racing line page switches to the personal line and shows progress until the targets are ready", async () => {
  let line: PersonalRacingLine = { status: "computing", retryAfterMs: 60_000 };
  const scene = await openScene({ line: () => line });
  expect(scene.lineMode()).toBe("off");
  await scene.openPage("Racing line");
  expect(scene.lineMode()).toBe("personal");
  const panel = within(screen.getByTestId("racing-line-panel"));
  expect((await panel.findByRole("status")).textContent).toContain("Generating your line");
  line = PERSONAL_LINE;
  await scene.client.invalidateQueries({ queryKey: ["racing-line"] });
  expect(await panel.findByRole("button", { name: "Corner 1" })).toBeDefined();
  expect(panel.queryByRole("status")).toBeNull();

  await scene.user.click(panel.getByRole("tab", { name: "Car profile" }));
  expect(await panel.findByRole("img", { name: /^Grip envelope: 2 speed ranges/ })).toBeDefined();
  expect(panel.getByText("0.5 m")).toBeDefined();
});

test("a corner target jumps to that corner and says how much time and how much trust it carries", async () => {
  const scene = await openScene();
  await scene.openPage("Racing line");
  const first = await screen.findByRole("button", { name: "Corner 1" });
  await scene.user.click(first);
  scene.arrive();
  expect(distance()).toBeCloseTo(160, 0);
  await scene.user.click(screen.getByRole("button", { name: "Corner 2" }));
  scene.arrive();
  expect(distance()).toBeCloseTo(410, 0);

  expect(screen.getByTestId("corner-targets-potential").textContent).toContain("0.35 s");
  expect(screen.getByText("High confidence")).toBeDefined();
  await scene.user.hover(screen.getByText("Low confidence"));
  expect(await screen.findByText(/^Best guess: your laps don't back this target yet/)).toBeDefined();
});

test("the speed chart adds the target speed only when the personal line is known", async () => {
  localStorage.setItem("replay-telemetry-open", "true");
  const scene = await openScene();
  await scene.user.click(await screen.findByRole("tab", { name: "Dynamics" }));
  await waitFor(() => expect(screen.getByText(/Target speed/)).toBeDefined());
  scene.unmount();
  mock.restore();
  const without = await openScene({ line: { status: "insufficient-data", reason: "too-few-laps" } });
  await without.user.click(await screen.findByRole("tab", { name: "Dynamics" }));
  expect(screen.queryByText(/Target speed/)).toBeNull();
});
