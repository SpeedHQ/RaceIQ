interface TimedFrame {
  receivedAtMs?: unknown;
}

const HANDOVER_WINDOW_MS = 10_000;
const INITIAL_RETRY_MS = 500;
const MAX_RETRY_MS = 30_000;

/**
 * True for a frame that is older than the one already shown. `/ws` and the live socket overlap
 * while a client moves between them. A larger gap means the server clock changed, not an overlap.
 */
export function isSupersededFrame(shown: TimedFrame | null, frame: TimedFrame): boolean {
  if (typeof shown?.receivedAtMs !== "number" || typeof frame.receivedAtMs !== "number") return false;
  const ageMs = shown.receivedAtMs - frame.receivedAtMs;
  return ageMs > 0 && ageMs < HANDOVER_WINDOW_MS;
}

/** The live socket shares `/ws`'s host. Secure pages cannot open it because it has no TLS. */
export function buildLiveSocketUrl(mainUrl: string, pageProtocol: string, port: number): string | null {
  const url = new URL(mainUrl);
  if (pageProtocol === "https:" || url.protocol !== "ws:") return null;
  url.port = String(port);
  url.search = "";
  return url.href;
}

export interface LiveSocketOptions {
  mainUrl: string;
  pageProtocol: string;
  onMessage(data: string): void;
  /** Tells the server whether `/ws` may stop repeating worker telemetry. */
  onAttachedChange(attached: boolean): void;
}

export interface LiveSocketClient {
  advertise(port: number | null): void;
  close(): void;
}

export function createLiveSocketClient({ mainUrl, pageProtocol, onMessage, onAttachedChange }: LiveSocketOptions): LiveSocketClient {
  let url: string | null = null;
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retryMs = INITIAL_RETRY_MS;

  function disconnect(): void {
    clearTimeout(retry);
    const previous = socket;
    socket = null;
    previous?.close();
  }

  function connect(target: string): void {
    const current = new WebSocket(target);
    socket = current;
    let attached = false;
    current.onopen = () => {
      if (socket !== current) return;
      attached = true;
      retryMs = INITIAL_RETRY_MS;
      onAttachedChange(true);
    };
    current.onmessage = (event) => {
      if (socket === current) onMessage(event.data);
    };
    current.onclose = () => {
      if (attached) onAttachedChange(false);
      if (socket !== current) return;
      retry = setTimeout(() => connect(target), retryMs);
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    };
  }

  return {
    advertise(port) {
      const next = port === null ? null : buildLiveSocketUrl(mainUrl, pageProtocol, port);
      if (next === url) return;
      url = next;
      retryMs = INITIAL_RETRY_MS;
      disconnect();
      if (next) connect(next);
    },
    close() {
      url = null;
      disconnect();
    },
  };
}
