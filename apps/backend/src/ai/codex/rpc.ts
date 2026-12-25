/** Private stdio boundary; never expose this interface as an application API. */
interface CodexTransport {
  stdout: ReadableStream<Uint8Array>;
  /** Flush one complete frame. Implementations must bound their own IO waits. */
  write(line: string): void | Promise<void>;
  /** Terminate only the owned child, with escalation, and await its exit. */
  close(): void | Promise<void>;
}

class CodexRpcError extends Error {
  readonly name = "CodexRpcError";
  readonly kind: "remote" | "closed" | "protocol" | "timeout" | "cancelled" | "overloaded";
  readonly code?: number;

  constructor(
    kind: CodexRpcError["kind"],
    message: string,
    code?: number,
  ) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRpcId(value: unknown): value is number | string {
  return (typeof value === "number" && Number.isSafeInteger(value)) || (typeof value === "string" && value.length > 0);
}

export class CodexRpcConnection {
  readonly closed: Promise<CodexRpcError>;
  #onClosed!: (error: CodexRpcError) => void;
  readonly #transport: CodexTransport;
  readonly #maxFrameBytes: number;
  readonly #onNotification?: (method: string, params: unknown) => void;
  readonly #onToolCall?: (params: unknown, signal: AbortSignal) => Promise<unknown>;
  readonly #toolAbort = new AbortController();
  readonly #serverRequestIds = new Set<string>();
  #activeToolCalls = 0;
  #nextId = 0;
  #terminalError?: CodexRpcError;
  #shutdownError?: CodexRpcError;
  #closing?: Promise<void>;
  readonly #pending = new Map<number, { resolve(value: unknown): void; reject(error: CodexRpcError): void }>();

  constructor(transport: CodexTransport, options: { maxFrameBytes?: number; onNotification?: (method: string, params: unknown) => void; onToolCall?: (params: unknown, signal: AbortSignal) => Promise<unknown> } = {}) {
    this.closed = new Promise((resolve) => {
      this.#onClosed = resolve;
    });
    this.#transport = transport;
    this.#maxFrameBytes = options.maxFrameBytes ?? 1024 * 1024;
    this.#onNotification = options.onNotification;
    this.#onToolCall = options.onToolCall;
    void this.#read();
  }

  /** Abort/deadline terminates this connection; active turns need higher-level interruption. */
  request(method: string, params: unknown, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<unknown> {
    const cancel = () => this.#stop(new CodexRpcError("cancelled", "Codex RPC cancelled"));
    if (options.signal?.aborted) cancel();
    if (this.#terminalError) return Promise.reject(this.#terminalError);
    if (this.#pending.size >= 64) return Promise.reject(new CodexRpcError("overloaded", "Codex pending RPC limit exceeded"));
    return new Promise((resolve, reject) => {
      const id = ++this.#nextId;
      const timer = setTimeout(() => this.#stop(new CodexRpcError("timeout", "Codex RPC deadline exceeded")), options.timeoutMs ?? 10_000);
      options.signal?.addEventListener("abort", cancel, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", cancel);
      };
      this.#pending.set(id, {
        resolve(value) {
          cleanup();
          resolve(value);
        },
        reject(error) {
          cleanup();
          reject(error);
        },
      });
      void Promise.resolve()
        .then(() => {
          if (!this.#terminalError) return this.#transport.write(JSON.stringify({ id, method, params }) + "\n");
        })
        .catch(() => this.#stop(new CodexRpcError("closed", "Codex connection write failed")));
    });
  }

  async close(): Promise<void> {
    this.#stop(new CodexRpcError("closed", "Codex connection closed"));
    await this.#closing;
    if (this.#shutdownError) throw this.#shutdownError;
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.#terminalError) throw this.#terminalError;
    try {
      await this.#transport.write(JSON.stringify({ method, params }) + "\n");
    } catch {
      this.#stop(new CodexRpcError("closed", "Codex connection write failed"));
      throw this.#terminalError;
    }
  }

  #stop(error: CodexRpcError): void {
    if (this.#terminalError) return;
    this.#terminalError = error;
    this.#toolAbort.abort();
    this.#onClosed(error);
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
    this.#closing = Promise.resolve()
      .then(() => this.#transport.close())
      .catch(() => {
        this.#shutdownError = new CodexRpcError("closed", "Codex transport shutdown failed");
      });
  }

  async #toolResponse(id: number | string, params: unknown): Promise<unknown> {
    if (!this.#onToolCall) return { id, error: { code: -32601, message: "No server requests are authorized on this connection" } };
    if (this.#activeToolCalls >= 64) return { id, error: { code: -32000, message: "Tool request limit exceeded" } };
    this.#activeToolCalls++;
    try {
      const result = await this.#onToolCall(params, this.#toolAbort.signal);
      const encoded = JSON.stringify({ id, result });
      if (result === undefined || Buffer.byteLength(encoded) > this.#maxFrameBytes) throw new Error("Invalid tool response");
      return { id, result };
    } catch {
      return { id, error: { code: -32603, message: "Tool request failed" } };
    } finally {
      this.#activeToolCalls--;
    }
  }

  async #serverRequest(id: number | string, method: string, params: unknown): Promise<void> {
    const key = `${typeof id}:${id}`;
    if (this.#serverRequestIds.has(key)) {
      this.#stop(new CodexRpcError("protocol", "Duplicate Codex server request"));
      return;
    }
    if (this.#serverRequestIds.size >= 1024) {
      this.#stop(new CodexRpcError("overloaded", "Codex server request limit exceeded"));
      return;
    }
    this.#serverRequestIds.add(key);
    const response = method === "item/tool/call"
      ? await this.#toolResponse(id, params)
      : { id, error: { code: -32601, message: "No server requests are authorized on this connection" } };
    if (this.#terminalError) return;
    try {
      await this.#transport.write(JSON.stringify(response) + "\n");
    } catch {
      this.#stop(new CodexRpcError("closed", "Codex connection write failed"));
    }
  }

  #handleMethod(message: Record<string, unknown>): void {
    if (typeof message.method !== "string" || !message.method || "result" in message || "error" in message) throw new Error("Invalid method envelope");
    if (!Object.hasOwn(message, "id")) {
      this.#onNotification?.(message.method, message.params);
      return;
    }
    if (!isRpcId(message.id)) throw new Error("Invalid request id");
    void this.#serverRequest(message.id, message.method, message.params);
  }

  #handleResponse(message: Record<string, unknown>): void {
    if (typeof message.id !== "number" || !Number.isSafeInteger(message.id)) throw new Error("Invalid response id");
    if ("result" in message === "error" in message) throw new Error("Invalid response envelope");
    const request = this.#pending.get(message.id);
    if ("error" in message) {
      if (!isRecord(message.error) || typeof message.error.code !== "number" || !Number.isSafeInteger(message.error.code)) throw new Error("Invalid RPC error");
      request?.reject(new CodexRpcError("remote", "Codex RPC request failed", message.error.code));
    } else request?.resolve(message.result);
    this.#pending.delete(message.id);
  }

  #handleMessage(message: unknown): void {
    if (!isRecord(message)) throw new Error("Invalid envelope");
    if (Object.hasOwn(message, "method")) this.#handleMethod(message);
    else this.#handleResponse(message);
  }

  async #read(): Promise<void> {
    try {
      let buffer = "";
      const decoder = new TextDecoder("utf-8", { fatal: true });
      for await (const chunk of this.#transport.stdout) {
        buffer += decoder.decode(chunk, { stream: true });
        let boundary: number;
        while ((boundary = buffer.indexOf("\n")) >= 0) {
          if (this.#terminalError) return;
          const line = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 1);
          if (Buffer.byteLength(line) > this.#maxFrameBytes) throw new Error("Frame limit");
          this.#handleMessage(JSON.parse(line));
        }
        if (Buffer.byteLength(buffer) > this.#maxFrameBytes) throw new Error("Frame limit");
      }
      buffer += decoder.decode();
      if (buffer.trim()) throw new Error("Truncated frame");
    } catch {
      this.#stop(new CodexRpcError("protocol", "Invalid Codex RPC stream"));
    } finally {
      this.#stop(new CodexRpcError("closed", "Codex connection closed"));
    }
  }
}
