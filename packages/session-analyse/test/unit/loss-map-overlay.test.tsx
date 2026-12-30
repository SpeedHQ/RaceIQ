import { answerRequests, renderWithQueries, screen } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { computeLapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { cornerTag, placeCornerValues } from "../../ui/time-loss/loss-map-geometry";
import { LossMap, type LossMapOverlay } from "../../ui/time-loss/loss-parts";
import { alignedLaps } from "../support/review-page";
import { LAPS } from "../support/time-loss";

afterEach(() => mock.restore());

const ZONES = [
  { index: 0, label: "T1", distanceStart: 0.1, distanceEnd: 0.3 },
  { index: 1, label: "T2", distanceStart: 0.7, distanceEnd: 0.9 },
];

function renderMap(overlay?: LossMapOverlay) {
  answerRequests({});
  const set = alignedLaps(LAPS.slice(0, 2));
  const [reference, lap] = set.laps;
  lap!.elapsedTimeS = reference!.elapsedTimeS.map((time, index) => time + index / 10);
  const loss = computeLapLoss(set, lap!.lapId, reference!.lapId, ZONES)!;
  renderWithQueries(<LossMap gameId="fm-2023" trackId={undefined} set={set} lapId={lap!.lapId} loss={loss} edges={null} overlay={overlay} onCorner={() => {}} />);
  const map = screen.getByTestId("time-loss-map");
  return {
    lines: [...map.querySelectorAll("path")].map((path) => path.getAttribute("stroke")),
    texts: [...map.querySelectorAll("text")].map((text) => [text.textContent, text.getAttribute("fill")]),
  };
}

test("an overlay colours the line, one path per run of a colour, and replaces the corner values", () => {
  const colors = Array.from({ length: 11 }, (_, index) => (index < 4 ? "red" : index < 8 ? "blue" : "red"));
  const { lines, texts } = renderMap({ colors, labels: new Map([[1, { text: "+12", color: "blue" }]]) });
  expect(lines).toEqual(["red", "blue", "red", "red", "blue", "red"]);
  expect(texts).toEqual([["T1", "var(--app-text)"], ["T2", "var(--app-text)"], ["+12", "blue"]]);
});

test("without an overlay the map shows the time loss", () => {
  const { lines, texts } = renderMap();
  expect(new Set(lines)).toEqual(new Set(["var(--status-danger)"]));
  expect(texts.map(([text]) => text)).toEqual(["T1", "+0.50", "T2", "+0.50"]);
});

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const isInside = (box: Box, width: number, height: number) => box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height;
const overlaps = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

test("corner values stay clear of the track, the edges and each other", () => {
  const width = 400, height = 300;
  const track = [{ x: 60, y: 250 }, { x: 60, y: 40 }, { x: 340, y: 40 }, { x: 340, y: 250 }, { x: 60, y: 250 }];
  const tags = [{ x: 60, y: 16 }, { x: 398, y: 40 }, { x: 340, y: 274 }, { x: 74, y: 150 }].map((at, i) => cornerTag(`T${i + 1}`, at, width));
  const texts = ["+123 km/h", "-0.45", "+17", "+8"];
  const spots = placeCornerValues({ tags, texts, pts: track, width, height });
  const boxes = spots.map((spot, i) => {
    const halfWidth = texts[i]!.length * 3.6;
    return { left: spot!.x - halfWidth, right: spot!.x + halfWidth, top: spot!.y - 6, bottom: spot!.y + 6 };
  });
  const trackSides: Box[] = [
    ...[60, 340].map((x) => ({ left: x, right: x, top: 40, bottom: 250 })),
    ...[40, 250].map((y) => ({ left: 60, right: 340, top: y, bottom: y })),
  ];
  for (const [i, box] of boxes.entries()) {
    expect(isInside(box, width, height)).toBe(true);
    for (const other of [...trackSides, ...boxes.slice(i + 1)]) expect(overlaps(box, other)).toBe(false);
  }
});
