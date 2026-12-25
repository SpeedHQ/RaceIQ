import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";
import type { WorkerMessage } from "../../protocol";

class FakeWorker extends EventEmitter {
  readonly messages: WorkerMessage[] = [];
  terminated = false;
  private exited = false;

  constructor(private readonly fleet: FakeFleet) {
    super();
  }

  postMessage(message: WorkerMessage): void {
    this.messages.push(message);
    if ("job" in message) this.fleet.started.push(new StartedJob(this, message.input as string));
    if ("close" in message && !this.fleet.ignoreClose) this.exit(0);
  }

  terminate(): Promise<number> {
    this.terminated = true;
    this.exit(1);
    return Promise.resolve(1);
  }

  exit(code: number): void {
    if (this.exited) return;
    this.exited = true;
    queueMicrotask(() => this.emit("exit", code));
  }

  ref(): void {}
  unref(): void {}
}

class StartedJob {
  constructor(readonly worker: FakeWorker, readonly label: string) {}

  finish(): void {
    this.worker.emit("message", { result: this.label, buffers: [] });
  }

  fail(error: string): void {
    this.worker.emit("message", { error });
  }
}

/** Workers whose jobs finish only when the test says so. A job's input is its label. */
export class FakeFleet {
  readonly workers: FakeWorker[] = [];
  readonly started: StartedJob[] = [];
  ignoreClose = false;

  readonly createWorker = (): Worker => {
    const worker = new FakeWorker(this);
    this.workers.push(worker);
    return worker as unknown as Worker;
  };

  labels(): string[] {
    return this.started.map(({ label }) => label);
  }

  job(label: string): StartedJob {
    const job = this.started.findLast((candidate) => candidate.label === label);
    if (!job) throw new Error(`Job ${label} has not started`);
    return job;
  }
}

/** Lets promise and Effect continuations run without waiting for any pool timer. */
export async function settled(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await new Promise<void>((resolve) => { setImmediate(resolve); });
}

export async function eventually(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Condition was not reached");
    await Bun.sleep(10);
  }
}
