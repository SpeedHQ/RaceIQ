const BEEP_FREQUENCY_HZ = 1000;
const BEEP_DURATION_S = 0.06;

let context: AudioContext | null = null;

/** Play one server-pushed proximity beep immediately. */
export function playProximityBeep(pan: number, volume: number): void {
  try {
    if (!context || context.state === "closed") context = new AudioContext({ latencyHint: "interactive" });
    if (context.state === "suspended") void context.resume().catch(() => undefined);
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const panner = context.createStereoPanner();
    const start = context.currentTime;
    oscillator.type = "sine";
    oscillator.frequency.value = BEEP_FREQUENCY_HZ;
    gain.gain.setValueAtTime(volume, start);
    gain.gain.setValueAtTime(0, start + BEEP_DURATION_S);
    panner.pan.value = pan;
    oscillator.connect(gain).connect(panner).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + BEEP_DURATION_S);
  } catch { /* autoplay blocked or audio unavailable */ }
}
