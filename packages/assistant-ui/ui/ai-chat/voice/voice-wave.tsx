import { cn } from "@raceiq/frontend-pure/class-names";
import type { InputLevelSource } from "@raceiq/voice-input";
import { useEffect, useRef } from "react";

const BARS = Array.from({ length: 23 }, (_, index) => index);
const FRAME_MS = 33;
const REST = 0.07;
const FLOOR_DB = -50;
const CEILING_DB = -12;

/** 0 to 1 on a decibel scale, so quiet and loud voices both read clearly. */
const loudness = (rms: number) => (rms <= 0 ? 0 : Math.min(1, Math.max(0, (20 * Math.log10(rms) - FLOOR_DB) / (CEILING_DB - FLOOR_DB))));

function barHeight(index: number, level: number, seconds: number): number {
  const fromCenter = (index - (BARS.length - 1) / 2) / (BARS.length / 2);
  const envelope = 1 - Math.min(1, fromCenter * fromCenter * 1.05);
  const ripple = Math.abs(Math.sin(index * 1.7 + seconds * 7.1) * Math.cos(index * 0.63 - seconds * 4.3));
  return Math.max(REST, level * envelope * (0.45 + 0.55 * ripple));
}

/** The microphone level as a row of bars. Gray and calm while `busy`; still with reduced motion. */
export function VoiceWave({ source, busy }: { source: InputLevelSource; busy: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bars = ref.current?.children;
    if (!bars || busy || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const draw = (level: number, seconds: number) => {
      for (const index of BARS) (bars[index] as HTMLElement).style.transform = `scaleY(${barHeight(index, level, seconds).toFixed(3)})`;
    };
    let level = 0;
    let peak = 0;
    let waited = 0;
    let seconds = 0;
    const unsubscribe = source.subscribeInput(({ rms }, durationMs) => {
      peak = Math.max(peak, rms);
      waited += durationMs;
      if (waited < FRAME_MS) return;
      seconds += waited / 1000;
      level += (loudness(peak) - level) * 0.35;
      peak = 0;
      waited = 0;
      draw(level, seconds);
    });
    return () => {
      unsubscribe();
      draw(0, 0);
    };
  }, [source, busy]);
  return (
    <div ref={ref} aria-hidden="true" className={cn("flex h-6 items-center justify-center gap-[3px]", busy ? "text-app-text-dim motion-safe:animate-pulse" : "text-app-text")}>
      {BARS.map((index) => <span key={index} className="h-full w-[3px] [transform:scaleY(0.07)] rounded-[2px] bg-current" />)}
    </div>
  );
}
