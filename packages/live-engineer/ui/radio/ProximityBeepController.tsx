import type { LiveRadarData } from "@raceiq/shared/telemetry/live/radar";
import { useEffect, useRef } from "react";
import { useSettings } from "../bindings";
import { useLiveEngineerHost } from "../host";
import { proximityBeep } from "./proximity-beep";

const BEEP_FREQUENCY_HZ = 1000;
const BEEP_DURATION_S = 0.06;
const IDLE_POLL_MS = 50;
const RADAR_STALE_MS = 750;

export function ProximityBeepController() {
  const { subscribeRadar } = useLiveEngineerHost();
  const { displaySettings } = useSettings();
  const settingsRef = useRef({ enabled: displaySettings.radioProximityBeepEnabled, volume: displaySettings.radioProximityBeepVolume });
  settingsRef.current = { enabled: displaySettings.radioProximityBeepEnabled, volume: displaySettings.radioProximityBeepVolume };

  useEffect(() => {
    let radar: LiveRadarData | null = null;
    let radarAt = 0;
    let context: AudioContext | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const beep = (volume: number, pan: number) => {
      context ??= new AudioContext();
      if (context.state === "suspended") void context.resume().catch(() => undefined);
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = BEEP_FREQUENCY_HZ;
      const start = context.currentTime;
      gain.gain.setValueAtTime(volume, start);
      gain.gain.setValueAtTime(0, start + BEEP_DURATION_S);
      const panner = context.createStereoPanner();
      panner.pan.value = pan;
      oscillator.connect(gain).connect(panner).connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + BEEP_DURATION_S);
    };

    const tick = () => {
      if (disposed) return;
      const { enabled, volume } = settingsRef.current;
      const fresh = performance.now() - radarAt < RADAR_STALE_MS;
      const next = enabled && volume > 0 && fresh ? proximityBeep(radar) : null;
      if (next) {
        try { beep(volume, next.pan); } catch { /* autoplay or audio unavailable */ }
      }
      timer = setTimeout(tick, next?.intervalMs ?? IDLE_POLL_MS);
    };

    const unsubscribe = subscribeRadar((next) => {
      radar = next;
      radarAt = performance.now();
    });
    tick();
    return () => {
      disposed = true;
      unsubscribe();
      clearTimeout(timer);
      void context?.close().catch(() => undefined);
    };
  }, [subscribeRadar]);

  return null;
}
