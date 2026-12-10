import { useEffect, useRef, useState } from "react";
import type { OverlayData } from "@/lib/streaming-data";
import { m } from "@/paraglide/messages";
import { DASH, OverlayLabel, OverlayPanel } from "./overlay-ui";

type Sample = { time: number; brake?: number; throttle?: number };
const WINDOW_MS = 10_000;
const MAX_SAMPLES = 600;
const GRAPH = { left: 42, right: 610, top: 16, bottom: 184 };

function pathFor(samples: readonly Sample[], key: "brake" | "throttle") {
  let path = "";
  let active = false;
  let previous: Sample | undefined;
  for (const sample of samples) {
    const value = sample[key];
    if (value === undefined) { active = false; previous = sample; continue; }
    const x = GRAPH.right - ((samples[samples.length - 1]!.time - sample.time) / WINDOW_MS) * (GRAPH.right - GRAPH.left);
    const y = GRAPH.bottom - (value / 100) * (GRAPH.bottom - GRAPH.top);
    const broken = !previous || (sample.time - previous.time > 1000) || previous[key] === undefined;
    path += `${active && !broken ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)} `;
    active = true;
    previous = sample;
  }
  return path.trim();
}

export function InputGraph({ data }: { data: OverlayData }) {
  const [samples, setSamples] = useState<Sample[]>([]);
  const identity = useRef<{ streamId: string; sessionId: number | null; sequence: number } | undefined>(undefined);
  useEffect(() => {
    const frame = data.inputFrame;
    if (data.status !== "live" || !frame) {
      if (identity.current) {
        identity.current = undefined;
        setSamples([]);
      }
      return;
    }
    const prior = identity.current;
    const changed = prior && (prior.streamId !== frame.streamId || prior.sessionId !== frame.sessionId);
    const backwards = prior && !changed && frame.sequence < prior.sequence;
    const duplicate = prior && !changed && !backwards && frame.sequence === prior.sequence;
    if (duplicate) return;
    const sample: Sample = { time: performance.now(), brake: data.brakePct, throttle: data.throttlePct };
    identity.current = frame;
    setSamples((old) => {
      const retained = changed || backwards ? [] : old.filter((entry) => sample.time - entry.time <= WINDOW_MS);
      return [...retained, sample].slice(-MAX_SAMPLES);
    });
  }, [data.status, data.inputFrame?.streamId, data.inputFrame?.sessionId, data.inputFrame?.sequence, data.brakePct, data.throttlePct]);

  const axes = [0, 50, 100].map((value) => ({ value, y: GRAPH.bottom - value / 100 * (GRAPH.bottom - GRAPH.top) }));
  const legends = [
    { key: "brake" as const, label: m.streaming_brake(), value: data.brakePct, color: "var(--ch-brake)" },
    { key: "throttle" as const, label: m.streaming_throttle(), value: data.throttlePct, color: "var(--ch-throttle)" },
  ];
  const title = m.streaming_inputs_title();
  return (
    <OverlayPanel title={title} bodyClassName="flex items-stretch gap-3 p-3">
      <svg className="block h-full min-w-0 flex-1 overflow-visible text-app-text" viewBox="0 0 640 208" preserveAspectRatio="none" role="img" aria-label={title}>
        {axes.map(({ value, y }) => <g key={value}><line x1={GRAPH.left} x2={GRAPH.right} y1={y} y2={y} stroke="var(--app-border)" strokeWidth="1" strokeDasharray={value === 50 ? "4 4" : undefined} /><text x="34" y={y + 4} textAnchor="end" fill="var(--app-text-muted)" fontSize="12" fontFamily="var(--font-mono)">{value}</text></g>)}
        <text x={GRAPH.left} y="204" fill="var(--app-text-muted)" fontSize="12" fontFamily="var(--font-mono)">−10s</text>
        <text x={(GRAPH.left + GRAPH.right) / 2} y="204" textAnchor="middle" fill="var(--app-text-muted)" fontSize="12" fontFamily="var(--font-mono)">−5s</text>
        <text x={GRAPH.right} y="204" textAnchor="end" fill="var(--app-text-muted)" fontSize="12" fontFamily="var(--font-mono)">0s</text>
        {legends.map(({ key, color }) => <path key={key} d={pathFor(samples, key)} fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
        {(samples.length === 1 || !data.inputFrame) && legends.map(({ key, color }) => { const value = samples.length === 1 ? samples[0]![key] : data[key === "brake" ? "brakePct" : "throttlePct"]; return value === undefined ? null : <circle key={key} cx={GRAPH.right} cy={GRAPH.bottom - value / 100 * (GRAPH.bottom - GRAPH.top)} r="4" fill={color} />; })}
      </svg>
      <div className="flex shrink-0 gap-2">
        {legends.map(({ key, label, value, color }) => (
          <div key={key} className="flex w-14 flex-col items-center gap-1.5">
            <span className="font-mono text-app-detail font-bold tabular-nums">{value === undefined ? DASH : Math.round(value)}</span>
            <div
              role="meter"
              aria-label={label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={value}
              aria-valuetext={value === undefined ? DASH : undefined}
              className="relative min-h-0 w-7 flex-1 overflow-hidden rounded-sm bg-app-progress-track"
            >
              {value !== undefined && <div className="absolute inset-x-0 bottom-0 transition-[height] duration-75 ease-linear" style={{ height: `${value}%`, backgroundColor: color }} />}
            </div>
            <OverlayLabel>{label}</OverlayLabel>
          </div>
        ))}
      </div>
    </OverlayPanel>
  );
}
