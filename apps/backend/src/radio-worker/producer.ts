import type { MessagePort } from "node:worker_threads";
import type { RadioOutput } from "@raceiq/backend-core/telemetry/live-pipeline";
import type { LiveEngineerDeliveryStatusV3, LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { RadioExperimentRun } from "@raceiq/live-engineer/server/radio";
import type { RadioProducerMessage, RadioStatusMessage } from "./protocol";

/** Sends one thread's lines and beeps to the radio worker, and answers for lines a lost worker cannot finish. */
export class RadioProducer implements RadioOutput {
  private readonly unfinished = new Set<string>();
  private readonly onStatus: (status: LiveEngineerDeliveryStatusV3) => void;
  private send: ((message: RadioProducerMessage) => void) | null = null;
  private port: MessagePort | null = null;

  constructor(onStatus: (status: LiveEngineerDeliveryStatusV3) => void) {
    this.onStatus = onStatus;
  }

  /** Changes the radio worker; null while there is none. */
  connect(send: ((message: RadioProducerMessage) => void) | null): void {
    this.send = send;
    const lost = [...this.unfinished];
    this.unfinished.clear();
    for (const deliveryId of lost) this.fail(deliveryId);
  }

  connectPort(port: MessagePort | null): void {
    this.port?.close();
    this.port = port;
    port?.on("message", (message: RadioStatusMessage) => this.receive(message.status));
    this.connect(port && ((message) => port.postMessage(message)));
  }

  receive(status: LiveEngineerDeliveryStatusV3): void {
    if (status.status !== "started") this.unfinished.delete(status.deliveryId);
    this.onStatus(status);
  }

  line(line: LiveEngineerVoiceLineMessageV3): void {
    if (!this.send) {
      this.fail(line.deliveryId);
      return;
    }
    this.unfinished.add(line.deliveryId);
    this.send({ type: "line", line });
  }

  // fallow-ignore-next-line unused-class-member -- called through radioWorker.producer in runtime/live-engineer.ts
  experimentRun(run: RadioExperimentRun): void {
    this.send?.({ type: "experiment-run", run });
  }

  beep(pan: number, volume: number): void {
    this.send?.({ type: "beep", pan, volume });
  }

  reset(): void {
    this.unfinished.clear();
    this.send?.({ type: "reset" });
  }

  private fail(deliveryId: string): void {
    this.onStatus({ type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId, status: "failed", reason: "audio-blocked" });
  }
}
