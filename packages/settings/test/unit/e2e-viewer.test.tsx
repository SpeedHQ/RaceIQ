import { fireEvent, render, screen, userEvent } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { E2EViewer } from "../../ui/settings/E2EViewer";

const packets = [0, 1, 2, 3].map((index) => ({ x: index * 10, y: index % 2, speed: 40 + index, throttle: 1, brake: 0 }));
const answers: Record<string, object> = {
  "/api/dev/e2e-files": { files: [
    { name: "older.riqdump", path: "", size: 1, modified: 1 },
    { name: "newer race.riqdump", path: "", size: 1, modified: 2 },
  ] },
  "/api/dev/e2e-packets/newer%20race.riqdump": { packetCount: 4, packets },
  "/api/dev/e2e-laps/newer%20race.riqdump": { laps: [{ lapNumber: 3, lapTime: 61.25, startPacketIndex: 1, endPacketIndex: 2, isValid: true }] },
};

function scrubTo(value: string) {
  fireEvent.change(screen.getByRole("slider"), { target: { value } });
}

afterEach(() => mock.restore());

test("draws a recording, reads the speed at the scrubbed packet and narrows to one lap", async () => {
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => Response.json(answers[String(input)]), { preconnect: fetch.preconnect }));
  const user = userEvent.setup();
  const { container } = render(<E2EViewer />);
  const files = await screen.findAllByText(/riqdump$/);
  expect(files.map((file) => file.textContent)).toEqual(["newer race.riqdump", "older.riqdump"]);
  await user.click(files[0]);
  expect(await screen.findByText("Raw recording")).toBeDefined();
  const points = () => container.querySelector("svg path")!.getAttribute("d")!.split(/[ML]/).length - 1;
  const shownSpeed = () => screen.getByText(/^Speed:/).textContent;
  expect([points(), shownSpeed()]).toEqual([4, "Speed: 43.0"]);

  scrubTo("2");
  expect([points(), shownSpeed()]).toEqual([2, "Speed: 41.0"]);

  await user.click(screen.getByRole("button", { name: /^L3/ }));
  expect(screen.getByText("Lap 3 • 61.25s")).toBeDefined();
  expect([points(), shownSpeed()]).toEqual([2, "Speed: 42.0"]);
  scrubTo("1");
  expect([points(), shownSpeed()]).toEqual([1, "Speed: 41.0"]);

  await user.click(screen.getByRole("button", { name: "Raw" }));
  expect(screen.getByText("Raw recording")).toBeDefined();
});
