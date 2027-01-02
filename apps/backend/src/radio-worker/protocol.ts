import type { MessagePort } from "node:worker_threads";
import type { LiveEngineerDeliveryStatusV3, LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { RadioAudioClient } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import type { RadioAnswerEnd, RadioExperimentRun, RadioStationSettings } from "@raceiq/live-engineer/server/radio";
import type { LogLevel } from "../live-worker/protocol";

export interface RadioWorkerData {
  /** Address clients use for the backend; the direct socket applies that address's access rules. */
  mainHttpPort: number;
  hosts: readonly string[];
  settings: RadioStationSettings;
}

/** What a thread that runs a live pipeline sends to the radio. */
export type RadioProducerMessage =
  | { type: "line"; line: LiveEngineerVoiceLineMessageV3 }
  | { type: "experiment-run"; run: RadioExperimentRun }
  | { type: "beep"; pan: number; volume: number }
  | { type: "reset" };

export interface RadioStatusMessage {
  type: "status";
  status: LiveEngineerDeliveryStatusV3;
}

/** A direct-socket request, already addressed to main. */
export interface RadioAccessRequest {
  url: string;
  headers: [string, string][];
  address: string;
}

export type MainToRadio =
  | RadioProducerMessage
  | { type: "live-port"; port: MessagePort }
  | { type: "settings"; settings: RadioStationSettings }
  | { type: "announcement"; text: string; volume: number }
  | { type: "answer"; id: string; wav: ArrayBuffer; fromMs: number }
  | { type: "answer-stop"; id: string }
  | { type: "speech"; id: number; wav: ArrayBuffer }
  | { type: "speech-failed"; id: number; error: string }
  | { type: "prewarmed"; text: string; wav: ArrayBuffer }
  | { type: "prewarmed-cleared" }
  | { type: "access-result"; id: number; deniedStatus: number | null }
  | { type: "relay-open"; id: number; client: RadioAudioClient }
  | { type: "relay-ready"; id: number; ready: boolean }
  | { type: "relay-taken"; id: number }
  | { type: "relay-close"; id: number }
  | { type: "stop" };

export type RadioToMain =
  | RadioStatusMessage
  | { type: "ready"; socketPort: number | null }
  | { type: "speaking"; speaking: boolean }
  | { type: "callout"; text: string | null }
  | { type: "answer-end"; id: string; status: RadioAnswerEnd }
  | { type: "listening"; listening: boolean }
  | { type: "synthesize"; id: number; text: string }
  | { type: "synthesize-abort"; id: number }
  | { type: "access"; id: number; request: RadioAccessRequest }
  | { type: "relay-text"; id: number; text: string }
  | { type: "relay-packet"; id: number; packet: Uint8Array<ArrayBuffer> }
  | { type: "log"; level: LogLevel; text: string }
  | { type: "stopped" };
