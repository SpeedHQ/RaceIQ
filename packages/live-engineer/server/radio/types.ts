import type { LiveEngineerDeliveryStatusV3, LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { RadioExperimentRun } from "./line-queue";
import type { RadioCalloutSettings } from "@raceiq/shared/racing/radio-callouts";

export interface RadioStationSettings extends RadioCalloutSettings {
  radioVolume: number;
  radioStaticEnabled: boolean;
}

export interface RadioStationOptions {
  settings: RadioStationSettings;
  /** Resolves a complete WAV; rejects when speech is unavailable. */
  synthesize(text: string, signal: AbortSignal): Promise<ArrayBuffer>;
  /** Receives one packet of the contract's PCM format; the station never reuses the array. */
  emitPacket(packet: Uint8Array<ArrayBuffer>): void;
  hasReadyClient(): boolean;
  onStatus(status: LiveEngineerDeliveryStatusV3): void;
  onSpeakingChange(speaking: boolean): void;
  /** Monotonic milliseconds. */
  now?: () => number;
}

/** Queues, renders, mixes and paces all radio audio. It owns its own wake-up timer. */
export interface RadioStation {
  receiveLine(line: LiveEngineerVoiceLineMessageV3): void;
  /** Drops waiting lines about an earlier state of the run. */
  experimentRunChanged(run: RadioExperimentRun): void;
  playAnnouncement(text: string, volume: number): void;
  playBeep(pan: number, volume: number): void;
  applySettings(settings: RadioStationSettings): void;
  /** Call when a client becomes ready or stops being ready. */
  clientsChanged(): void;
  /** Stops output, clears the queue and cancels synthesis. */
  reset(): void;
  dispose(): void;
}
