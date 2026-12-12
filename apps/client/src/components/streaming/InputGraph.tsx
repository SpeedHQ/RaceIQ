import { useEffect, useRef, useState, type ReactNode } from "react";
import type { OverlayData } from "@/lib/streaming-data";
import { m } from "@/paraglide/messages";
import { DASH, OverlayLabel, OverlayPanel } from "./overlay-ui";

type Sample = { time: number; values: readonly (number | undefined)[] };
type Series = { label: string; value: number | undefined; color: string };
type Scale = { min: number; max: number; ticks: readonly { value: number; label: string; dashed?: boolean }[] };
const WINDOW_MS = 10_000;
const MAX_SAMPLES = 600;
const GRAPH = { left: 42, right: 610, top: 16, bottom: 184 };
const PEDAL_SCALE: Scale = { min: 0, max: 100, ticks: [{ value: 0, label: "0" }, { value: 50, label: "50", dashed: true }, { value: 100, label: "100" }] };

const yFor = (value: number, scale: Scale) => GRAPH.bottom - ((value - scale.min) / (scale.max - scale.min)) * (GRAPH.bottom - GRAPH.top);

function pathFor(samples: readonly Sample[], index: number, scale: Scale) {
  let path = "";
  let active = false;
  let previous: Sample | undefined;
  for (const sample of samples) {
    const value = sample.values[index];
    if (value === undefined) { active = false; previous = sample; continue; }
    const x = GRAPH.right - ((samples[samples.length - 1]!.time - sample.time) / WINDOW_MS) * (GRAPH.right - GRAPH.left);
    const y = yFor(value, scale);
    const broken = !previous || (sample.time - previous.time > 1000) || previous.values[index] === undefined;
    path += `${active && !broken ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)} `;
    active = true;
    previous = sample;
  }
  return path.trim();
}

function useInputHistory(data: OverlayData, values: readonly (number | undefined)[]): readonly Sample[] {
  const [samples, setSamples] = useState<Sample[]>([]);
  const identity = useRef<{ streamId: string; sessionId: number | null; sequence: number } | undefined>(undefined);
  const latest = useRef(values);
  latest.current = values;
  const valuesKey = values.join("|");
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
    const sample: Sample = { time: performance.now(), values: latest.current };
    identity.current = frame;
    setSamples((old) => {
      const retained = changed || backwards ? [] : old.filter((entry) => sample.time - entry.time <= WINDOW_MS);
      return [...retained, sample].slice(-MAX_SAMPLES);
    });
  }, [data.status, data.inputFrame?.streamId, data.inputFrame?.sessionId, data.inputFrame?.sequence, valuesKey]);
  return samples;
}

function InputHistoryPanel({ title, data, series, scale, meters }: {
  title: string;
  data: OverlayData;
  series: readonly Series[];
  scale: Scale;
  meters: ReactNode;
}) {
  const samples = useInputHistory(data, series.map(({ value }) => value));
  return (
    <OverlayPanel title={title} bodyClassName="flex items-stretch gap-3 p-3">
      <svg className="block h-full min-w-0 flex-1 overflow-visible text-app-text" viewBox="0 0 640 208" preserveAspectRatio="none" role="img" aria-label={title}>
        {scale.ticks.map(({ value, label, dashed }) => { const y = yFor(value, scale); return <g key={value}><line x1={GRAPH.left} x2={GRAPH.right} y1={y} y2={y} stroke="var(--app-border)" strokeWidth="1" strokeDasharray={dashed ? "4 4" : undefined} /><text x="34" y={y + 4} textAnchor="end" fill="var(--app-text-muted)" fontSize="12" fontFamily="var(--font-mono)">{label}</text></g>; })}
        <text x={GRAPH.left} y="204" fill="var(--app-text-muted)" fontSize="12" fontFamily="var(--font-mono)">−10s</text>
        <text x={(GRAPH.left + GRAPH.right) / 2} y="204" textAnchor="middle" fill="var(--app-text-muted)" fontSize="12" fontFamily="var(--font-mono)">−5s</text>
        <text x={GRAPH.right} y="204" textAnchor="end" fill="var(--app-text-muted)" fontSize="12" fontFamily="var(--font-mono)">0s</text>
        {series.map(({ label, color }, index) => <path key={label} d={pathFor(samples, index, scale)} fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
        {(samples.length === 1 || !data.inputFrame) && series.map(({ label, value: live, color }, index) => { const value = samples.length === 1 ? samples[0]!.values[index] : live; return value === undefined ? null : <circle key={label} cx={GRAPH.right} cy={yFor(value, scale)} r="4" fill={color} />; })}
      </svg>
      {meters}
    </OverlayPanel>
  );
}

export function PedalInputGraph({ data }: { data: OverlayData }) {
  const series = [
    { label: m.streaming_brake(), value: data.brakePct, color: "var(--ch-brake)" },
    { label: m.streaming_throttle(), value: data.throttlePct, color: "var(--ch-throttle)" },
  ];
  return (
    <InputHistoryPanel
      title={m.streaming_inputs_title()}
      data={data}
      series={series}
      scale={PEDAL_SCALE}
      meters={(
        <div className="flex shrink-0 gap-2">
          {series.map(({ label, value, color }) => (
            <div key={label} className="flex w-14 flex-col items-center gap-1.5">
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
      )}
    />
  );
}

function formatSteer(value: number | undefined): string {
  if (value === undefined) return DASH;
  const rounded = Math.round(value);
  if (rounded === 0) return "0";
  return `${rounded < 0 ? m.streaming_steering_left() : m.streaming_steering_right()} ${Math.abs(rounded)}`;
}

export function SteeringInputGraph({ data }: { data: OverlayData }) {
  const label = m.streaming_steering();
  const value = data.steerPct;
  const color = "var(--ch-steer)";
  const scale: Scale = { min: -100, max: 100, ticks: [{ value: -100, label: m.streaming_steering_left() }, { value: 0, label: "0", dashed: true }, { value: 100, label: m.streaming_steering_right() }] };
  return (
    <InputHistoryPanel
      title={m.streaming_steering_title()}
      data={data}
      series={[{ label, value, color }]}
      scale={scale}
      meters={(
        <div className="flex w-28 shrink-0 flex-col items-center justify-center gap-1.5">
          <span className="font-mono text-app-detail font-bold tabular-nums">{formatSteer(value)}</span>
          <div
            role="meter"
            aria-label={label}
            aria-valuemin={-100}
            aria-valuemax={100}
            aria-valuenow={value}
            aria-valuetext={formatSteer(value)}
            className="relative h-3 w-full overflow-hidden rounded-sm bg-app-progress-track"
          >
            <div className="absolute inset-y-0 left-1/2 w-px bg-app-border" />
            {value !== undefined && <div className="absolute inset-y-0 transition-[left,width] duration-75 ease-linear" style={{ left: `${50 + Math.min(0, value) / 2}%`, width: `${Math.abs(value) / 2}%`, backgroundColor: color }} />}
          </div>
          <OverlayLabel>{label}</OverlayLabel>
        </div>
      )}
    />
  );
}
