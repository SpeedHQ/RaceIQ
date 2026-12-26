import type { LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { RadioStationSettings } from "../../../server/radio";
import { createRadioStation, type RadioStationRuntime } from "../../../server/radio/station";

interface WavOptions {
  sampleRate?: number;
  channels?: number;
  float?: boolean;
  declaredDataBytes?: number;
}

export function makeWav(samples: Float32Array, options: WavOptions = {}): ArrayBuffer {
  const { sampleRate = 24_000, channels = 1, float = false } = options;
  const sampleBytes = float ? 4 : 2;
  const dataBytes = samples.length * channels * sampleBytes;
  const view = new DataView(new ArrayBuffer(44 + dataBytes));
  view.setUint32(0, 0x52494646);
  view.setUint32(4, 36 + dataBytes, true);
  view.setUint32(8, 0x57415645);
  view.setUint32(12, 0x666d7420);
  view.setUint32(16, 16, true);
  view.setUint16(20, float ? 3 : 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * sampleBytes, true);
  view.setUint16(32, channels * sampleBytes, true);
  view.setUint16(34, sampleBytes * 8, true);
  view.setUint32(36, 0x64617461);
  view.setUint32(40, options.declaredDataBytes ?? dataBytes, true);
  let at = 44;
  for (const sample of samples) {
    for (let channel = 0; channel < channels; channel += 1) {
      if (float) view.setFloat32(at, sample, true);
      else view.setInt16(at, Math.round(sample * 32767), true);
      at += sampleBytes;
    }
  }
  return view.buffer as ArrayBuffer;
}

export function tone(ms: number, sampleRate = 24_000, frequencyHz = 600, level = 0.5): Float32Array {
  return Float32Array.from({ length: (ms * sampleRate) / 1000 }, (_, index) => level * Math.sin((2 * Math.PI * frequencyHz * index) / sampleRate));
}

export const speech = (ms: number): ArrayBuffer => makeWav(tone(ms));
export const silence = (ms: number): ArrayBuffer => makeWav(new Float32Array(ms * 24));

export function voiceLine(deliveryId: string, overrides: Partial<LiveEngineerVoiceLineMessageV3> = {}): LiveEngineerVoiceLineMessageV3 {
  return {
    type: "live-engineer-voice-line", protocolVersion: 3, gameId: "f1-2025", deliveryId, decisionId: deliveryId, family: "race-engineer",
    mode: "automatic", priority: "normal", sourceSequence: 1, sessionId: "s", timelineEpoch: 1, createdSessionTimeMs: 0,
    expiresSessionTimeMs: 100_000, segmentIds: ["pace.one"], text: `${deliveryId} text`, ...overrides,
  };
}

export const spotterLine = (deliveryId: string) => voiceLine(deliveryId, { family: "spotter" });
export const damageLine = (deliveryId: string) => voiceLine(deliveryId, { segmentIds: ["race-engineer.damage-front-wing"] });

const radioSettings: RadioStationSettings = {
  radioSpotterEnabled: true, radioRaceEngineerEnabled: true, radioStationaryCalloutsEnabled: true, radioGameCallouts: {},
  radioVolume: 0.8, radioStaticEnabled: false, radioQuestionAudioEnabled: true,
};

async function flush(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

class FakeTime implements RadioStationRuntime {
  now = 1000;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();
  private nextId = 1;

  get pendingTimers(): number { return this.timers.size; }

  wallNow(): number { return this.now; }

  setTimer(callback: () => void, delayMs: number): unknown {
    const id = this.nextId++;
    this.timers.set(id, { at: this.now + delayMs, callback });
    return id;
  }

  clearTimer(timer: unknown): void { this.timers.delete(timer as number); }

  /** Moves the clock without running timers, as a stalled thread or a sleeping PC does. */
  stall(ms: number): void { this.now += ms; }

  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    await flush();
    for (;;) {
      const due = [...this.timers].filter(([, timer]) => timer.at <= end).toSorted(([, a], [, b]) => a.at - b.at)[0];
      if (!due) break;
      const [id, timer] = due;
      this.timers.delete(id);
      this.now = Math.max(this.now, timer.at);
      timer.callback();
      await flush();
    }
    this.now = Math.max(this.now, end);
  }
}

interface SentPacket { at: number; bytes: number; left: Int16Array; right: Int16Array }

export const peak = (samples: Iterable<number>): number => {
  let highest = 0;
  for (const sample of samples) highest = Math.max(highest, Math.abs(sample));
  return highest;
};

export const loudness = (packets: SentPacket[]): number => peak(packets.map((packet) => Math.max(peak(packet.left), peak(packet.right))));

export function radioHarness(options: { settings?: Partial<RadioStationSettings>; synthesize?: (text: string, signal: AbortSignal) => Promise<ArrayBuffer> } = {}) {
  const time = new FakeTime();
  const packets: SentPacket[] = [];
  const statuses: string[] = [];
  const statusTimes = new Map<string, number>();
  const speaking: boolean[] = [];
  const callouts: (string | null)[] = [];
  const answers: string[] = [];
  const texts: string[] = [];
  const signals: AbortSignal[] = [];
  const client = { ready: true };
  const settings = { ...radioSettings, ...options.settings };
  const synthesize = options.synthesize ?? (async () => speech(200));
  const station = createRadioStation({
    settings,
    synthesize: (text, signal) => { texts.push(text); signals.push(signal); return synthesize(text, signal); },
    emitPacket: (packet) => {
      const samples = new Int16Array(packet.buffer, packet.byteOffset, packet.byteLength / 2);
      packets.push({
        at: time.now, bytes: packet.byteLength,
        left: samples.filter((_, index) => index % 2 === 0), right: samples.filter((_, index) => index % 2 === 1),
      });
    },
    hasReadyClient: () => client.ready,
    onStatus: (status) => {
      const label = [status.deliveryId, status.status, status.reason].filter(Boolean).join(":");
      statuses.push(label);
      statusTimes.set(label, time.now);
    },
    onSpeakingChange: (value) => speaking.push(value),
    onCalloutChange: (text) => callouts.push(text),
    onAnswerEnd: (id, status) => answers.push(`${id}:${status}`),
    now: () => time.now,
  }, time);
  return { station, time, packets, statuses, statusTimes, speaking, callouts, answers, texts, signals, client, settings };
}
