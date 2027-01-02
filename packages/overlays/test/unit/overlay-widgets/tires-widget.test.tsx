import { render, screen } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { TiresWidget } from "../../../ui/components/widgets/CarWidgets";
import type { OverlayData } from "../../../ui/lib/streaming-data";

const wheel = { tempC: 92, coreTempC: 88, brakeTempC: 400, healthPct: 96, pressure: { value: 27.6, unit: "psi" as const } };
const probed = { ...wheel, surfaceProfileC: { inner: 80, middle: 90, outer: 100 } };
const data: OverlayData = {
  status: "live", simulator: "ac-evo", speedUnit: "mph", standings: [], nearby: [], weather: {},
  raceDataStatus: "waiting", damageDataStatus: "waiting", sectorsDataStatus: "waiting", fuelDataStatus: "waiting", tiresDataStatus: "available",
  tires: { wheels: { fl: probed, fr: probed, rl: probed, rr: probed } },
};

test("the tires widget names and converts every probe and keeps the other readings", () => {
  const { container } = render(<TiresWidget data={data} unit="imperial" />);
  expect(screen.getByRole("img", { name: /^FL/ }).getAttribute("aria-label")).toBe("FL outer: 212°F, middle: 194°F, inner: 176°F, core: 190°F, BRK: 752°F, Health: 96%, Pressure: 27.6 psi");
  expect(screen.getByRole("img", { name: /^FR/ }).getAttribute("aria-label")).toBe("FR inner: 176°F, middle: 194°F, outer: 212°F, core: 190°F, BRK: 752°F, Health: 96%, Pressure: 27.6 psi");
  for (const reading of ["212", "190", "752", "96%HP", "27.6psi"]) expect(container.textContent).toContain(reading);
});

test("tire health read at a pit stop says how long it has not changed", () => {
  const tires = { ...data.tires!, lastPitUnchangedForMs: 120_000 };
  expect(render(<TiresWidget data={{ ...data, tires }} unit="metric" />).container.textContent).toContain("Last pit, unchanged 2:00");
});

test("the tires widget says when the game has no tire data or has not sent it yet", () => {
  const { rerender } = render(<TiresWidget data={{ ...data, tires: undefined, tiresDataStatus: "unsupported" }} unit="metric" />);
  const unsupported = screen.getByRole("status").textContent;
  rerender(<TiresWidget data={{ ...data, tires: undefined, tiresDataStatus: "waiting" }} unit="metric" />);
  expect(screen.getByRole("status").textContent).not.toBe(unsupported);
});
