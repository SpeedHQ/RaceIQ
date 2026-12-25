/** Audio of one line, kept until it has been played so a cut line can start again without new synthesis. */
export class SpeechBuffer {
  private readonly chunks: Uint8Array[] = [];
  private state: "loading" | "complete" | "failed" = "loading";
  private change = Promise.withResolvers<void>();

  get playable(): boolean {
    return this.chunks.length > 0 && this.state !== "failed";
  }

  get failed(): boolean {
    return this.state === "failed";
  }

  /** Reads `source` to its end; false when it stopped early. */
  async fill(source: ReadableStream<Uint8Array>, signal: AbortSignal, onAudio: () => void): Promise<boolean> {
    const reader = source.getReader();
    const stop = () => {
      this.end("failed");
      reader.cancel().catch(() => {});
    };
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    try {
      while (this.state === "loading") {
        const { done, value } = await reader.read();
        if (this.state !== "loading") break;
        if (done) this.end(this.chunks.length > 0 ? "complete" : "failed");
        else {
          this.chunks.push(value);
          this.notify();
          if (this.chunks.length === 1) onAudio();
        }
      }
    } catch {
      this.end("failed");
    } finally {
      signal.removeEventListener("abort", stop);
    }
    return this.state === "complete";
  }

  stream(): ReadableStream<Uint8Array> {
    let next = 0;
    return new ReadableStream({
      pull: async (controller) => {
        while (next >= this.chunks.length && this.state === "loading") await this.change.promise;
        const chunk = this.chunks[next++];
        if (chunk) controller.enqueue(chunk);
        else if (this.state === "complete") controller.close();
        else controller.error(new Error("Speech was interrupted"));
      },
    });
  }

  private end(state: "complete" | "failed"): void {
    if (this.state !== "loading") return;
    this.state = state;
    this.notify();
  }

  private notify(): void {
    this.change.resolve();
    this.change = Promise.withResolvers();
  }
}
