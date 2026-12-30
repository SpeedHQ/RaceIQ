import { useLayoutEffect, useMemo, useRef } from "react";
import { m } from "@raceiq/client-platform/messages";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { CornerAdvice } from "../../../coaching/coaching-model";
import { differsFromTarget, metres, speedText, targetPointText } from "../../../coaching/coaching-text";
import type { CoachingCamera, CoachingScene } from "./coaching-scene";
import { cornerStretch } from "./corner-timeline";
import { placeSceneLabels } from "./label-placement";

interface SceneLabel {
  key: string;
  distance: number;
  /** Metres above the suggested line. */
  height: number;
  title: string;
  details: string[];
  tone: keyof typeof TITLE_TONE;
  corner?: number;
}

const TITLE_TONE = {
  brake: "font-semibold text-(--status-danger)",
  throttle: "font-semibold text-(--status-success)",
  apex: "font-semibold text-(--status-warning)",
  yours: "font-medium text-app-text-secondary",
  corner: "font-semibold text-app-text",
} as const;

const BOX = "absolute top-0 left-0 grid rounded-xl px-2 py-1 text-left text-app-detail leading-snug whitespace-nowrap text-app-text-secondary @4xl/workspace:px-3 @4xl/workspace:py-1.5";

function cornerLabels(corner: CornerAdvice, lapLength: number, units: ReturnType<typeof useUnits>): SceneLabel[] {
  const { apex, brake, throttle } = cornerStretch(corner, lapLength);
  const labels: SceneLabel[] = [{
    key: "apex", distance: apex, height: 1.2, title: corner.label, tone: "apex",
    details: corner.minSpeed.target === null ? [] : [speedText(corner.minSpeed.target, units)],
  }];
  const points = [
    { key: "brake", point: brake, advice: corner.brake, here: m.coaching_brake_here(), you: m.coaching_you_brake() },
    { key: "throttle", point: throttle, advice: corner.throttle, here: m.coaching_throttle_here(), you: m.coaching_you_throttle() },
  ] as const;
  for (const { key, point, advice, here, you } of points) {
    if (point.target === null || advice.target === null) continue;
    labels.push({ key, distance: point.target, height: 6, title: here, details: [targetPointText(advice, lapLength)], tone: key });
    if (point.yours === null || advice.yours === null || !differsFromTarget(advice, lapLength)) continue;
    labels.push({ key: `${key}-yours`, distance: point.yours, height: 3.4, title: you, details: [metres(advice.yours)], tone: "yours" });
  }
  return labels;
}

function lapLabels(corners: readonly CornerAdvice[], marked: readonly number[]): SceneLabel[] {
  return corners.map(({ corner, label, apexDistance, brake, throttle }) => {
    const shown = marked.includes(corner);
    const details = shown ? [
      brake.target === null ? null : `${m.racing_line_map_brake()} ${metres(brake.target)}`,
      throttle.target === null ? null : `${m.racing_line_map_full_throttle()} ${metres(throttle.target)}`,
    ].filter((detail) => detail !== null) : [];
    return { key: `corner-${corner}`, distance: apexDistance, height: shown ? 18 : 3, title: label, details, tone: shown ? "corner" : "yours", corner };
  });
}

/** The labels of the scene. React renders them; the scene moves them each time it draws. */
export function SceneLabels({ scene, camera, corners, corner, marked, lapLength, units, onSelectCorner }: {
  scene: CoachingScene;
  camera: CoachingCamera;
  corners: readonly CornerAdvice[];
  corner: CornerAdvice | null;
  marked: readonly number[];
  lapLength: number;
  units: ReturnType<typeof useUnits>;
  onSelectCorner: (corner: number) => void;
}) {
  const boxes = useRef<HTMLDivElement>(null);
  const joins = useRef<SVGSVGElement>(null);
  const labels = useMemo(
    () => (camera === "lap" ? lapLabels(corners, marked) : corner ? cornerLabels(corner, lapLength, units) : []),
    [camera, corners, corner, marked, lapLength, units],
  );

  useLayoutEffect(() => {
    scene.onDraw = () => {
      if (!boxes.current || !joins.current) return;
      const elements = Array.from(boxes.current.children) as HTMLElement[];
      const lines = Array.from(joins.current.children);
      const anchors = labels.map(({ distance, height }, i) => ({ ...scene.project(distance, height), width: elements[i]!.offsetWidth, height: elements[i]!.offsetHeight }));
      placeSceneLabels(anchors, scene.roadOnScreen(), scene.viewport()).forEach((place, i) => {
        const element = elements[i]!, line = lines[i]!;
        element.style.visibility = place ? "visible" : "hidden";
        line.setAttribute("visibility", place ? "visible" : "hidden");
        if (!place) return;
        element.style.transform = `translate(${place.x.toFixed(1)}px, ${place.y.toFixed(1)}px)`;
        line.setAttribute("x1", String(anchors[i]!.x));
        line.setAttribute("y1", String(anchors[i]!.y));
        line.setAttribute("x2", String(place.endX));
        line.setAttribute("y2", String(place.endY));
      });
    };
    scene.invalidate();
    return () => { scene.onDraw = undefined; };
  }, [scene, labels]);

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <svg ref={joins} aria-hidden="true" className="absolute inset-0 h-full w-full">
        {labels.map(({ key }) => <line key={key} visibility="hidden" className="stroke-app-text-secondary" />)}
      </svg>
      <div ref={boxes}>
        {labels.map(({ key, title, details, tone, corner: index }) => {
          const content = <><b className={`text-app-subtext ${TITLE_TONE[tone]}`}>{title}</b>{details.map((detail) => <span key={detail}>{detail}</span>)}</>;
          if (index === undefined) return <div key={key} style={{ visibility: "hidden" }} className={`${BOX} ${tone === "yours" ? "bg-app-card" : "bg-app-selected"}`}>{content}</div>;
          return (
            <button key={key} type="button" style={{ visibility: "hidden" }} aria-pressed={index === corner?.corner} onClick={() => onSelectCorner(index)}
              className={`${BOX} pointer-events-auto cursor-pointer outline-none hover:bg-app-surface-hover focus-visible:ring-2 focus-visible:ring-app-accent aria-pressed:bg-app-surface-hover ${details.length ? "bg-app-selected" : ""}`}>
              {content}
            </button>
          );
        })}
      </div>
    </div>
  );
}
