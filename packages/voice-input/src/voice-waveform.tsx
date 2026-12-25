import { useEffect, useRef } from "react";

export interface InputLevel { rms: number; speech: boolean }
export type InputListener = (level: InputLevel, durationMs: number) => void;
/** Anything that reports the microphone level once per captured frame. */
export interface InputLevelSource { subscribeInput(listener: InputListener): () => void }

const BAR_MS = 40;
const REDUCED_MOTION_BAR_MS = 400;
const BAR_WIDTH = 2;
const BAR_STEP = 4;
const FLOOR_DB = -50;
const CEILING_DB = -12;

/** Bar height from 0 to 1 on a decibel scale, so quiet and loud voices both read clearly. */
function barHeight(rms: number): number {
  if (rms <= 0) return 0;
  return Math.min(1, Math.max(0, (20 * Math.log10(rms) - FLOOR_DB) / (CEILING_DB - FLOOR_DB)));
}

function drawBars(canvas: HTMLCanvasElement, bars: InputLevel[]): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { clientWidth: width, clientHeight: height } = canvas;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.scale(scale, scale);
  context.fillStyle = getComputedStyle(canvas).color;
  const count = Math.floor(width / BAR_STEP);
  if (bars.length > count) bars.splice(0, bars.length - count);
  for (let index = 0; index < count; index++) {
    const bar = bars[bars.length - count + index];
    const barPixels = Math.max(BAR_WIDTH, bar ? barHeight(bar.rms) * height : 0);
    context.globalAlpha = bar?.speech ? 1 : 0.3;
    context.fillRect(index * BAR_STEP, (height - barPixels) / 2, BAR_WIDTH, barPixels);
  }
}

/** Scrolling microphone level; bars brighten while the driver is speaking. */
export function VoiceWaveform({ source }: { source: InputLevelSource }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const barMs = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? REDUCED_MOTION_BAR_MS : BAR_MS;
    const bars: InputLevel[] = [];
    let peak: InputLevel = { rms: 0, speech: false };
    let elapsed = 0;
    drawBars(canvas, bars);
    return source.subscribeInput((level, durationMs) => {
      peak = { rms: Math.max(peak.rms, level.rms), speech: peak.speech || level.speech };
      elapsed += durationMs;
      if (elapsed < barMs) return;
      bars.push(peak);
      peak = { rms: 0, speech: false };
      elapsed = 0;
      drawBars(canvas, bars);
    });
  }, [source]);
  return <canvas ref={ref} aria-hidden="true" className="h-12 w-full max-w-80 text-app-accent" />;
}
