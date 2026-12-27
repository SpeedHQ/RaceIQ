const FRAME = 1024;

class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(opened: FakeSocket[]) { opened.push(this); }
  send(data: unknown) { this.sent.push(typeof data === "string" ? JSON.parse(data) : data); }
  close() { this.readyState = 3; this.onclose?.(); }
}

interface Track { stopped: boolean; onended: (() => void) | null; stop(): void }

export type FakeMicrophone = ReturnType<typeof installFakeMicrophone>;

/** Replaces the microphone and the listen socket, with or without a page. */
export function installFakeMicrophone() {
  const saved: { target: object; name: string; descriptor?: PropertyDescriptor }[] = [];
  const define = (target: object, name: string, value: unknown) => {
    saved.push({ target, name, descriptor: Object.getOwnPropertyDescriptor(target, name) });
    Object.defineProperty(target, name, { value, configurable: true, writable: true });
  };
  const sockets: FakeSocket[] = [];
  const tracks: Track[] = [];
  const settings: { failure: Error | null } = { failure: null };
  let port: { onmessage: ((event: { data: Float32Array }) => void) | null } | null = null;

  const mediaDevices = {
    getUserMedia: async () => {
      if (settings.failure) throw settings.failure;
      const track: Track = { stopped: false, onended: null, stop() { track.stopped = true; } };
      tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    },
  };
  if (typeof document === "undefined") {
    define(globalThis, "window", { isSecureContext: true });
    define(globalThis, "navigator", { mediaDevices });
  } else {
    define(window, "isSecureContext", true);
    define(navigator, "mediaDevices", mediaDevices);
  }
  define(globalThis, "AudioContext", class {
    sampleRate = 48_000;
    state = "running";
    destination = {};
    audioWorklet = { addModule: async () => {} };
    resume = async () => {};
    close = async () => {};
    createMediaStreamSource = () => ({ connect() {} });
  });
  define(globalThis, "AudioWorkletNode", class {
    port = { onmessage: null };
    constructor() { port = this.port; }
    connect() {}
  });
  define(globalThis, "WebSocket", class extends FakeSocket {
    constructor() { super(sockets); }
  });

  return {
    sockets,
    tracks,
    settings,
    receive: (message: object) => sockets.at(-1)!.onmessage?.({ data: JSON.stringify(message) }),
    ready() {
      sockets.at(-1)!.onopen?.();
      this.receive({ type: "ready" });
    },
    speak() { for (let frame = 0; frame < 4; frame += 1) port?.onmessage?.({ data: new Float32Array(FRAME).fill(0.2) }); },
    audioSent: () => sockets.at(-1)!.sent.filter((entry) => entry instanceof Int16Array).length,
    restore() {
      for (const { target, name, descriptor } of saved.reverse()) {
        if (descriptor) Object.defineProperty(target, name, descriptor);
        else Reflect.deleteProperty(target, name);
      }
    },
  };
}
