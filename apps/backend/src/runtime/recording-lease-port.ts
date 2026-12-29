import { acquireRecordingLease } from "@raceiq/backend-core/session-capture/recording-lease";
import type { RecordingLease } from "@raceiq/backend-core/session-capture/recording-owner";

/** The startup worker asks the main thread for the recordings, because only that thread knows when a session records. */
export type RecordingLeaseRequest = { type: "recording-lease-request" | "recording-lease-release"; leaseId: number };
type RecordingLeaseResponse = { type: "recording-lease-granted" | "recording-lease-refused" | "recording-lease-yield"; leaseId: number };

export function isRecordingLeaseRequest(message: { type: string }): message is RecordingLeaseRequest {
  return message.type === "recording-lease-request" || message.type === "recording-lease-release";
}

export function isRecordingLeaseResponse(message: { type: string }): message is RecordingLeaseResponse {
  return message.type.startsWith("recording-lease-");
}

/** Main-thread side: holds leases for one worker and gives them back when it exits. */
export class RecordingLeaseHost {
  private readonly post: (message: RecordingLeaseResponse) => void;
  private readonly leases = new Map<number, RecordingLease>();
  /** Requests that the worker withdrew before the recordings became free. */
  private readonly withdrawn = new Set<number>();
  private closed = false;

  constructor(post: (message: RecordingLeaseResponse) => void) {
    this.post = post;
  }

  receive({ type, leaseId }: RecordingLeaseRequest): void {
    if (type === "recording-lease-request") void this.grant(leaseId);
    else this.release(leaseId);
  }

  close(): void {
    this.closed = true;
    for (const leaseId of [...this.leases.keys()]) this.release(leaseId);
  }

  private async grant(leaseId: number): Promise<void> {
    const lease = await acquireRecordingLease().catch((error) => {
      console.warn("[StartupWorker] Recordings are not free for the storage pass:", error);
      return null;
    });
    if (this.closed || this.withdrawn.delete(leaseId)) {
      lease?.release();
      return;
    }
    if (!lease) {
      this.post({ type: "recording-lease-refused", leaseId });
      return;
    }
    this.leases.set(leaseId, lease);
    lease.signal.addEventListener("abort", () => {
      if (this.leases.has(leaseId)) this.post({ type: "recording-lease-yield", leaseId });
    }, { once: true });
    this.post({ type: "recording-lease-granted", leaseId });
  }

  private release(leaseId: number): void {
    const lease = this.leases.get(leaseId);
    if (!lease) {
      this.withdrawn.add(leaseId);
      return;
    }
    this.leases.delete(leaseId);
    lease.release();
  }
}

interface ClientLease {
  controller: AbortController;
  granted: boolean;
  answer: (lease: RecordingLease | null) => void;
}

/** Worker side. The holder of a lease releases it. */
export class RecordingLeaseClient {
  private readonly post: (message: RecordingLeaseRequest) => void;
  private readonly leases = new Map<number, ClientLease>();
  private nextId = 0;
  private closed = false;

  constructor(post: (message: RecordingLeaseRequest) => void) {
    this.post = post;
  }

  acquire(): Promise<RecordingLease | null> {
    if (this.closed) return Promise.resolve(null);
    const leaseId = ++this.nextId;
    const { promise, resolve } = Promise.withResolvers<RecordingLease | null>();
    this.leases.set(leaseId, { controller: new AbortController(), granted: false, answer: resolve });
    this.post({ type: "recording-lease-request", leaseId });
    return promise;
  }

  receive({ type, leaseId }: RecordingLeaseResponse): void {
    const lease = this.leases.get(leaseId);
    if (!lease) return;
    if (type === "recording-lease-yield") {
      lease.controller.abort(new Error("A session started recording"));
    } else if (type === "recording-lease-refused") {
      this.leases.delete(leaseId);
      lease.answer(null);
    } else {
      lease.granted = true;
      lease.answer({ signal: lease.controller.signal, release: () => this.release(leaseId) });
    }
  }

  /** Stops a running pass at its next step; it still releases its lease itself. */
  close(): void {
    this.closed = true;
    for (const [leaseId, { controller, granted, answer }] of this.leases) {
      controller.abort(new Error("The startup worker is stopping"));
      if (granted) continue;
      answer(null);
      this.release(leaseId);
    }
  }

  private release(leaseId: number): void {
    if (this.leases.delete(leaseId)) this.post({ type: "recording-lease-release", leaseId });
  }
}
