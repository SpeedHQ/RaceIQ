import type { RadioToMain } from "./protocol";

interface PendingSpeech {
  resolve(wav: ArrayBuffer): void;
  reject(error: Error): void;
}

/** Speech from the engine on main. Lines it synthesized ahead of time are kept here, so they start while main is busy. */
export class RadioSpeech {
  private readonly prewarmed = new Map<string, ArrayBuffer>();
  private readonly pending = new Map<number, PendingSpeech>();
  private readonly send: (message: RadioToMain) => void;
  private nextId = 0;

  constructor(send: (message: RadioToMain) => void) {
    this.send = send;
  }

  readonly synthesize = async (text: string, signal: AbortSignal): Promise<ArrayBuffer> => {
    signal.throwIfAborted();
    const prewarmed = this.prewarmed.get(text);
    if (prewarmed) return prewarmed;
    const id = this.nextId++;
    const { promise, resolve, reject } = Promise.withResolvers<ArrayBuffer>();
    const onAbort = (): void => {
      this.send({ type: "synthesize-abort", id });
      reject(new Error("Synthesis cancelled"));
    };
    this.pending.set(id, { resolve, reject });
    signal.addEventListener("abort", onAbort, { once: true });
    this.send({ type: "synthesize", id, text });
    try {
      return await promise;
    } finally {
      this.pending.delete(id);
      signal.removeEventListener("abort", onAbort);
    }
  };

  resolve(id: number, wav: ArrayBuffer): void {
    this.pending.get(id)?.resolve(wav);
  }

  reject(id: number, error: string): void {
    this.pending.get(id)?.reject(new Error(error));
  }

  addPrewarmed(text: string, wav: ArrayBuffer): void {
    this.prewarmed.set(text, wav);
  }

  clearPrewarmed(): void {
    this.prewarmed.clear();
  }
}
