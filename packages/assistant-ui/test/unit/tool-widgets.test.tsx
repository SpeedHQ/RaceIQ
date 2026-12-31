import { render, screen, userEvent, within } from "@raceiq/test-dom";
import { AssistantRuntimeProvider, ThreadPrimitive, type ThreadMessageLike, useLocalRuntime } from "@assistant-ui/react";
import { describe, expect, test } from "bun:test";
import { type ComponentProps, StrictMode } from "react";
import { TooltipProvider } from "@raceiq/client-ui/tooltip";
import { EMPTY_COMPONENTS, ThreadComponentsContext } from "../../ui/assistant-ui/thread-context";
import { ThreadMessage } from "../../ui/assistant-ui/thread-message";

type Components = ComponentProps<typeof ThreadComponentsContext.Provider>["value"];
type Part = Exclude<ThreadMessageLike["content"], string>[number];

function Reply({ parts, components }: { parts: Part[]; components: Components }) {
  const runtime = useLocalRuntime({ run: async () => ({ content: [] }) }, { initialMessages: [{ role: "assistant", content: parts }] });
  return (
    <TooltipProvider>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadComponentsContext.Provider value={components}>
          <ThreadPrimitive.Root><ThreadPrimitive.Messages>{() => <ThreadMessage />}</ThreadPrimitive.Messages></ThreadPrimitive.Root>
        </ThreadComponentsContext.Provider>
      </AssistantRuntimeProvider>
    </TooltipProvider>
  );
}

function toolCall(toolName: string, result?: unknown, isError = false): Part {
  return { type: "tool-call", toolCallId: `call-${toolName}`, toolName, args: {}, argsText: "{}", ...(result === undefined ? {} : { result }), ...(isError ? { isError } : {}) };
}

const reply = (parts: Part[], components = EMPTY_COMPONENTS) => render(<StrictMode><Reply parts={parts} components={components} /></StrictMode>);
const card = (name: string | RegExp) => within(screen.getByRole("region", { name }));
const slots = (container: HTMLElement) => [...container.querySelectorAll('[data-slot="tool-group-trigger"], [data-slot="tool-widget"]')].map((element) => element.getAttribute("data-slot"));

const corner = (label: string, deltaSeconds: number, timeA = 5, timeB = 5) => ({ label, deltaSeconds, timeA, timeB });
const comparison = (corners: ReturnType<typeof corner>[]) => ({
  ok: true, lapA: { lapId: 1, lapNumber: 4, lapTime: 90 }, lapB: { lapId: 2, lapNumber: 7, lapTime: 90.25 }, timeDeltaSec: -0.25, corners,
});
const wing = { component: "Front Wing", from: 20, to: 22, min: 0, max: 50 };
const applied = { ok: true, version: 2, label: "v1.1", fileName: "v1.1.json", fileWritten: true, scale: "native", applied: [wing], skipped: [] };
const brake = (directionToTryOnTarget: "earlier" | "later", testBrakeOnDistanceM: number) => ({
  name: "T4", targetSeconds: 5.21, referenceSeconds: 5.02, referenceLap: 7, quickerBySeconds: 0.19, actionId: "action-1",
  instruction: { evidenceId: "evidence-1", measurement: "first-brake-application", directionToTryOnTarget, phase: "entry", targetLap: 4, referenceLap: 7, metres: 8, targetLapDistanceM: 412, testBrakeOnDistanceM },
});
const reference = (rank: number, author: string, setup: Record<string, number>, delta: Record<string, number>) => ({ rank, lapTime: `1:2${rank}.000`, team: "Any", author, weather: "Dry", inputDevice: "Wheel", setup, delta });

describe("lap comparison card", () => {
  test("shows each corner's signed gap in words, the biggest swing and the whole-lap gap", () => {
    reply([toolCall("compare_laps", comparison([corner("T1", 0.15), corner("T2", -0.4), corner("T3", 0, 0, 0)]))]);
    const laps = card("Lap 4 against Lap 7");
    expect(laps.getByText("Biggest swing: T2, -0.400 s · Whole lap: -0.250 s")).toBeDefined();
    expect(laps.getAllByRole("listitem").map((row) => row.textContent)).toEqual(["T1+0.150 s lost", "T2Biggest swing-0.400 s gained", "T3Not measured"]);
    expect([...document.querySelectorAll("[data-delta]")].map((bar) => bar.getAttribute("data-delta"))).toEqual(["loss", "gain"]);
  });

  test("a long lap scrolls in a region the keyboard can reach, and keeps the biggest swing in the header", () => {
    reply([toolCall("compare_laps", comparison(Array.from({ length: 27 }, (_, index) => corner(`T${index + 1}`, index === 26 ? 0.5 : 0.01))))]);
    const list = screen.getByRole("region", { name: "Time difference per corner" });
    expect(list.tabIndex).toBe(0);
    expect(within(list).getAllByRole("listitem")).toHaveLength(27);
    expect(screen.getByText(/^Biggest swing: T27, \+0\.500 s/)).toBeDefined();
  });

  test("a comparison against an invalid lap says it is for practice", () => {
    reply([toolCall("get_segment_gaps", { available: true, targetLap: 3, referenceLap: 9, practiceComparison: true, segments: [{ name: "T1", targetMinusReferenceSeconds: 0.2 }] })]);
    expect(card("Lap 3 against Lap 9").getByText(/practice comparison/)).toBeDefined();
  });
});

describe("setup change card", () => {
  test("a preview shows the move on the setting's range and that nothing is saved", () => {
    const { container } = reply([toolCall("preview_change", { ok: true, noop: false, scale: "native", ...wing })]);
    const preview = card("Proposed change");
    expect(preview.getByText("Not saved yet")).toBeDefined();
    expect(screen.getByRole("region", { name: "Proposed change" }).textContent).toContain("20 → 22");
    expect(container.querySelector('[data-slot="value-track"]')).not.toBeNull();
  });

  test("a written file is named, and refused changes are listed without the internal reason", () => {
    reply([toolCall("apply_changes", { ...applied, skipped: [{ component: "Rear Wing", reason: "no rule for knob" }] })]);
    const saved = card("Applied as v1.1");
    expect(saved.getByText("Setup file written: v1.1.json")).toBeDefined();
    expect(saved.getByText("Not changed: Rear Wing")).toBeDefined();
    expect(screen.queryByText(/no rule for knob/)).toBeNull();
  });

  test("without a written file the driver is told to enter the values, and no file is named", () => {
    reply([toolCall("apply_changes", { ...applied, fileWritten: false })]);
    expect(card("Applied as v1.1").getByText("No setup file was written. Enter these values in the game.")).toBeDefined();
    expect(screen.queryByText(/v1\.1\.json/)).toBeNull();
  });

  test("setup clicks are labelled as clicks and have no range", () => {
    const { container } = reply([toolCall("preview_change", { ok: true, noop: false, scale: "clicks", component: "Rear Wing", from: 6, to: 7, min: null, max: null })]);
    expect(card("Proposed change").getByText("click 7")).toBeDefined();
    expect(container.querySelector('[data-slot="value-track"]')).toBeNull();
  });

  test("the same setting changed twice keeps both steps in order, and a fixed range has no track", () => {
    const { container } = reply([toolCall("apply_changes", { ...applied, applied: [{ ...wing, min: 20, max: 20 }, { ...wing, from: 22, to: 24, min: 20, max: 20 }] })]);
    expect(card("Applied as v1.1").getAllByRole("listitem").map((row) => row.textContent)).toEqual(["Front Wing20 → 22", "Front Wing22 → 24"]);
    expect(container.querySelector('[data-slot="value-track"]')).toBeNull();
  });

  test("a value outside the setting's range keeps its real number while the marker stays on the track", () => {
    const { container } = reply([toolCall("preview_change", { ok: true, noop: false, scale: "native", ...wing, from: 60, to: 55 })]);
    expect(card("Proposed change").getByText("55")).toBeDefined();
    const track = container.querySelector<HTMLElement>('[data-slot="value-track"] > div')!;
    expect(track.style.getPropertyValue("--from")).toBe("100%");
    expect(track.style.getPropertyValue("--to")).toBe("100%");
  });
});

describe("corner action card", () => {
  const points = () => [...document.querySelectorAll("[data-brake-point]")].map((point) => point.getAttribute("data-brake-point"));

  test.each([
    ["earlier" as const, 404, ["try", "driven"]],
    ["later" as const, 420, ["driven", "try"]],
  ])("a brake point to try %s sits on its real side, in direction of travel", (direction, distance, order) => {
    reply([toolCall("select_corner_action", [brake(direction, distance)])]);
    const action = card("Try this on your next lap");
    expect(action.getByText(`8 m ${direction}`)).toBeDefined();
    expect(points()).toEqual(order);
    expect(action.getByText("Schematic, not to track shape")).toBeDefined();
    expect(action.getByText("Gap at this corner: 0.190 s")).toBeDefined();
    expect(screen.queryByText(/evidence-1|action-1/)).toBeNull();
  });

  test("a line change shows no brake strip, and corners without a change are named", () => {
    const line = { ...brake("earlier", 404), instruction: { measurement: "driven-line-offset", directionToTryOnTarget: "wider", phase: "exit", targetLap: 4, referenceLap: 7, metres: 0.6, targetLapDistanceM: 500 } };
    reply([toolCall("select_corner_action", [line, { ...line, name: "T5", instruction: null }])]);
    const action = card("Try this on your next lap");
    expect(action.getByText("Exit · 0.6 m wider")).toBeDefined();
    expect(points()).toEqual([]);
    expect(action.getByText("No measured change: T5")).toBeDefined();
  });
});

test("a recorded drill shows its version, instruction and corners", () => {
  reply([toolCall("record_drill", { ok: true, version: 2, label: "v1.1", title: "Brake later into T4", instruction: "Hold to the 40 m board.", corners: ["T4", "T5"] })]);
  const drill = card("Drill recorded as v1.1");
  expect(drill.getByText("Brake later into T4")).toBeDefined();
  expect(drill.getByText("Hold to the 40 m board.")).toBeDefined();
  expect(drill.getByText("T4, T5")).toBeDefined();
});

test("a drill without corners is for the whole lap", () => {
  reply([toolCall("record_drill", { ok: true, version: 2, label: "v1.1", title: "Shift earlier", instruction: "Shift one light earlier.", corners: [] })]);
  expect(card("Drill recorded as v1.1").getByText("Whole lap")).toBeDefined();
});

test("a single community setup has no picker, names an unknown setting by its key and skips one-sided settings", () => {
  reply([toolCall("compare_f1_setup_to_catalog", {
    available: true, lapId: 1, currentSetup: { newKnob: 3, frontWing: 20 },
    references: [reference(1, "Ada", { newKnob: 5, rearWing: 12 }, { newKnob: 2, rearWing: 12 })],
  })]);
  const setups = card("Your setup against community setups");
  expect(setups.queryByRole("button")).toBeNull();
  expect(setups.getAllByRole("row").slice(1).map((row) => row.textContent)).toEqual(["newKnob35"]);
});

test("choosing another community setup changes the compared values", async () => {
  reply([toolCall("compare_f1_setup_to_catalog", {
    available: true, lapId: 1, trackName: "Monza", currentSetup: { frontWing: 20, frontBrakeBias: 58, rearWing: 10 },
    references: [
      reference(1, "Ada", { frontWing: 24, frontBrakeBias: 55, rearWing: 10 }, { frontWing: 4, frontBrakeBias: -3 }),
      reference(2, "Ben", { frontWing: 31, frontBrakeBias: 58, rearWing: 10 }, { frontWing: 11 }),
    ],
  })]);
  const setups = card("Your setup against community setups");
  const rows = () => setups.getAllByRole("row").slice(1).map((row) => row.textContent);
  expect(rows()).toEqual(["Front Wing2024", "Brake Bias58%55%"]);
  expect(setups.getByText("Matching settings: 1")).toBeDefined();
  await userEvent.click(setups.getByRole("button", { name: "#2" }));
  expect(rows()).toEqual(["Front Wing2031"]);
  expect(setups.getByText(/Ben/)).toBeDefined();
  expect(setups.getByText("Matching settings: 2")).toBeDefined();
});

describe("where cards appear", () => {
  test("a card leaves its tool group, and the ordinary calls around it stay grouped in order", () => {
    const { container } = reply([toolCall("get_symptoms", { ok: true }), toolCall("compare_laps", comparison([corner("T1", 0.15)])), toolCall("get_setup", { ok: true })]);
    expect(slots(container)).toEqual(["tool-group-trigger", "tool-widget", "tool-group-trigger"]);
    expect([...container.querySelectorAll('[data-slot="tool-group-trigger"]')].map((group) => group.textContent)).toEqual(["1 call", "1 call"]);
  });

  test.each<[string, Part]>([
    ["a call without a result", toolCall("compare_laps")],
    ["a failed call", toolCall("compare_laps", comparison([corner("T1", 0.15)]), true)],
    ["a refused call", toolCall("apply_changes", { ok: false, error: "Not confirmed" })],
    ["a comparison without a measured corner", toolCall("compare_laps", comparison([corner("T1", 0, 0, 0)]))],
    ["an older saved result", toolCall("apply_changes", { ...applied, fileWritten: undefined })],
    ["a tool named like an object member", toolCall("constructor", { ok: true })],
    ["corner metrics", toolCall("get_corner_metrics", { ok: true, corners: [{ label: "T1", minSpeed: 90 }] })],
  ])("%s keeps the plain tool row", (_case, part) => {
    const { container } = reply([part]);
    expect(slots(container)).toEqual(["tool-group-trigger"]);
  });

  test("a chat with its own tool rows shows those instead of a card", () => {
    const { container } = reply([toolCall("compare_laps", comparison([corner("T1", 0.15)]))], {
      ToolFallback: ({ toolName }) => <span>own row: {toolName}</span>,
      ToolGroup: ({ children }) => <div>{children}</div>,
    });
    expect(screen.getByText("own row: compare_laps")).toBeDefined();
    expect(slots(container)).toEqual([]);
  });
});
