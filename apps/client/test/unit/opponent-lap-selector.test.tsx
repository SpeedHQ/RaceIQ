import { renderWithQueries } from "@raceiq/test-dom";
import { expect, mock, test } from "bun:test";
import type { OpponentLapSummary } from "@raceiq/lap-replay-contracts";
import { OpponentLapSelector } from "../../src/components/comparison/ComparisonSelectors";
import { ControlLabelsHost } from "../../src/features/control-labels-host";
import { choose, compareButton, opponentLap, optionsOf, select, unavailableLap } from "../support/opponent-laps";

const LAPS = [
  opponentLap("full"),
  opponentLap("partial", { lapNumber: 2, coverage: "partial" }),
  unavailableLap("none", { lapNumber: 3 }),
  opponentLap("timing", { vehicleId: 3, driverName: "Timing-only opponent", mode: "timing-only", lapTime: { state: "ok", value: 18 } as OpponentLapSummary["lapTime"] }),
];

function openSelector(laps: OpponentLapSummary[]) {
  const onChange = mock((_id: string | null) => {});
  const view = renderWithQueries(<ControlLabelsHost><OpponentLapSelector laps={laps} value={null} onChange={onChange} /></ControlLabelsHost>);
  return { ...view, onChange };
}

test("only comparable laps are offered, partial and timing-only ones included, and a choice waits for Compare this lap", async () => {
  const { user, onChange } = openSelector(LAPS);
  expect(await optionsOf(user, "Driver")).toEqual(["Controlled opponent", "Timing-only opponent"]);
  await choose(user, "Driver", "Controlled opponent");
  expect(await optionsOf(user, "Recorded opponent lap")).toEqual(["Ferrari 499P · Lap 1 · 0:12.000", "Ferrari 499P · Lap 2 · 0:12.000"]);
  await choose(user, "Recorded opponent lap", "Ferrari 499P · Lap 2 · 0:12.000");
  expect(onChange).not.toHaveBeenCalled();
  await user.click(compareButton());
  expect(onChange.mock.calls).toEqual([["partial"]]);
});

test("without comparable laps nothing can be chosen, also after picking a session", async () => {
  const { user } = openSelector([unavailableLap("a"), unavailableLap("b", { lapNumber: 2 })]);
  const usable = () => [select("Driver"), select("Recorded opponent lap"), compareButton()].filter((control) => !control.disabled);
  expect(usable()).toEqual([]);
  expect(await optionsOf(user, "Sessions")).toEqual(["All sessions", "Session 1"]);
  await choose(user, "Sessions", "Session 1");
  expect(usable()).toEqual([]);
});

test("a driver and lap can be chosen with the keyboard alone", async () => {
  const { user, onChange } = openSelector(LAPS);
  select("Driver").focus();
  await user.keyboard("{ArrowDown}{Enter}");
  expect(select("Driver").value).toBe("Controlled opponent");
  select("Recorded opponent lap").focus();
  await user.keyboard("{ArrowDown}{Enter}");
  expect(select("Recorded opponent lap").value).toBe("Ferrari 499P · Lap 1 · 0:12.000");
  compareButton().focus();
  await user.keyboard("{Enter}");
  expect(onChange.mock.calls).toEqual([["full"]]);
});

test("the replay picker switches the lap as soon as one is chosen", async () => {
  const onChange = mock((_id: string | null) => {});
  const { user } = renderWithQueries(<ControlLabelsHost><OpponentLapSelector laps={LAPS} value="full" onChange={onChange} selectImmediately /></ControlLabelsHost>);
  expect(select("Driver").value).toBe("Controlled opponent");
  await choose(user, "Recorded opponent lap", "Ferrari 499P · Lap 2 · 0:12.000");
  expect(onChange.mock.calls).toEqual([["partial"]]);
});
