const SAMPLE_RATE = 48_000;
const FRAME = 1024;
const SPEECH_RATE = 24_000;
const SPEECH_BYTES = 480;

class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  closed = false;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  readonly url: string;
  constructor(url: string, opened: FakeSocket[]) {
    this.url = url;
    opened.push(this);
  }
  send(data: unknown) { this.sent.push(typeof data === "string" ? JSON.parse(data) : data); }
  close() { this.closed = true; }
}

interface Track { enabled: boolean; stopped: boolean; onended: (() => void) | null; stop(): void }
interface Sound { state: "playing" | "stopped" | "ended"; onended: (() => void) | null }

export type VoiceDevices = ReturnType<typeof installVoiceDevices>;

/** Replaces the microphone, the speakers and the listen socket, with or without a page. */
export function installVoiceDevices() {
  const saved: { target: object; name: string; descriptor?: PropertyDescriptor }[] = [];
  const define = (target: object, name: string, value: unknown) => {
    saved.push({ target, name, descriptor: Object.getOwnPropertyDescriptor(target, name) });
    Object.defineProperty(target, name, { value, configurable: true, writable: true });
  };
  const sockets: FakeSocket[] = [];
  const tracks: Track[] = [];
  const sounds: Sound[] = [];
  const settings: { microphoneFailure: Error | null } = { microphoneFailure: null };
  let microphone: { onmessage: ((event: { data: Float32Array }) => void) | null } | null = null;

  const mediaDevices = {
    getUserMedia: async () => {
      if (settings.microphoneFailure) throw settings.microphoneFailure;
      const track: Track = { enabled: true, stopped: false, onended: null, stop() { track.stopped = true; } };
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
    sampleRate = SAMPLE_RATE;
    currentTime = 0;
    state = "running";
    destination = {};
    audioWorklet = { addModule: async () => {} };
    resume = async () => {};
    close = async () => {};
    createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
    createBuffer = (_channels: number, length: number, rate: number) => ({ duration: length / rate, copyToChannel() {} });
    createBufferSource = () => {
      const sound: Sound & Record<string, unknown> = {
        state: "playing", onended: null, buffer: null,
        connect() {},
        start() { sounds.push(sound); },
        stop() { sound.state = "stopped"; },
      };
      return sound;
    };
  });
  define(globalThis, "AudioWorkletNode", class {
    port = { onmessage: null, postMessage() {}, close() {} };
    constructor() { microphone = this.port; }
    connect() {}
    disconnect() {}
  });
  define(globalThis, "WebSocket", class extends FakeSocket {
    constructor(url: string) { super(url, sockets); }
  });

  return {
    sockets,
    tracks,
    sounds,
    settings,
    playing: () => sounds.filter(({ state }) => state === "playing").length,
    /** Lets every scheduled sound reach its end. */
    playOut() {
      for (const sound of sounds) {
        if (sound.state !== "playing") continue;
        sound.state = "ended";
        sound.onended?.();
      }
    },
    receive: (message: object) => sockets.at(-1)?.onmessage?.({ data: JSON.stringify(message) }),
    ready() {
      sockets.at(-1)?.onopen?.();
      this.receive({ type: "ready" });
    },
    noise(seconds: number, rms: number) {
      for (let frame = 0; frame < (seconds * SAMPLE_RATE) / FRAME; frame++) microphone?.onmessage?.({ data: new Float32Array(FRAME).fill(rms) });
    },
    restore() {
      for (const { target, name, descriptor } of saved.reverse()) {
        if (descriptor) Object.defineProperty(target, name, descriptor);
        else Reflect.deleteProperty(target, name);
      }
    },
  };
}

/** A moment of streamed speech, as the server sends it. */
export function speechWav(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + SPEECH_BYTES);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, text: string) => { for (let index = 0; index < 4; index++) bytes[offset + index] = text.charCodeAt(index); };
  tag(0, "RIFF");
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SPEECH_RATE, true);
  view.setUint32(28, SPEECH_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, SPEECH_BYTES, true);
  return bytes;
}
