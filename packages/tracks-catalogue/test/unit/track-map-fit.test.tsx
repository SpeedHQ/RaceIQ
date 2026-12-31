import { render, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { InlineTrackMap } from "../../ui/track/InlineTrackMap";
import { serve } from "../support/tracks-page";

let restore = () => {};
afterEach(() => restore());

test("a published outline is framed around its own shape, not the exported viewport", async () => {
  Object.assign(SVGSVGElement.prototype, { getBBox: () => ({ x: 300, y: -120, width: 100, height: 50 }) });
  ({ restore } = serve({ "/map.svg": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="40"><path class="center-line" d="M300 -120L400 -70"/><path class="pit-lane" d="M0 0L900 900"/></svg>' }));
  const { container } = render(<InlineTrackMap src="/map.svg" alt="Map" />);
  await waitFor(() => expect(container.querySelector("svg")).not.toBeNull());
  const svg = container.querySelector("svg")!;
  expect(svg.getAttribute("viewBox")).toBe("297.5 -122.5 105 55");
  expect([svg.getAttribute("width"), svg.getAttribute("height"), svg.hasAttribute("preserveAspectRatio")]).toEqual(["100%", "100%", false]);
  expect([...svg.querySelectorAll("path")].map((path) => path.getAttribute("class"))).toEqual(["center-line"]);
});

test("event handlers in a map file never reach the page", async () => {
  Object.assign(SVGSVGElement.prototype, { getBBox: () => ({ x: 0, y: 0, width: 10, height: 10 }) });
  ({ restore } = serve({ "/map.svg": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"><path class="center-line" onclick="alert(1)" d="M0 0L10 10"/></svg>' }));
  const { container } = render(<InlineTrackMap src="/map.svg" alt="Map" />);
  await waitFor(() => expect(container.querySelector(".center-line")).not.toBeNull());
  expect(container.innerHTML).not.toMatch(/\son\w+=/);
});
