import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { END, HERE, PROJECT, R, VOCALS_OUT, VOICES, redline } from "./cut.mjs";

const RATE = 48000, N = Math.floor(END * RATE);
const LOUDNESS = -14, QUIETEST = -15, MAX_LIMITING = 3, MP3_PEAK = -1;
const VOICE_LEVEL = -13, LINE_DUCK = 2, CAUTION_DUCK = 2, VOCAL_CUT = 10, MID_DIP = 6;

const gain = db => 10 ** (db / 20), toDb = x => 20 * Math.log10(x + 1e-9);
const ffmpeg = (args, input) => {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", ...args], { input, maxBuffer: 2 ** 30 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return r;
};
const bytes = x => Buffer.from(x.buffer, x.byteOffset, x.byteLength);
const RAW = ["-f", "f32le", "-ar", String(RATE), "-ac", "2", "-i", "-"];
const load = (file, channels) => {
  const { stdout } = ffmpeg(["-v", "error", "-i", `${HERE}/${file}`, "-af", `aresample=${RATE}:filter_size=64:cutoff=0.97`, "-ac", String(channels), "-f", "f32le", "-"]);
  return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length));
};
const loudness = (args, input) => {
  const log = ffmpeg([...args, "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"], input).stderr.toString();
  return [[...log.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].at(-1)[1], [...log.matchAll(/Peak:\s+(-?[\d.]+) dBFS/g)].at(-1)[1]].map(Number);
};

/** 0..1 curve with cosine ramps: 1 between a and b, `up` seconds before a, `down` seconds after b. */
const hold = (a, b, up, down) => t => {
  const x = t <= a - up || t >= b + down ? 0 : t < a ? (t - a + up) / up : t <= b ? 1 : (b + down - t) / down;
  return 0.5 - 0.5 * Math.cos(Math.PI * x);
};
const rms = (x, from = 0, to = x.length) => { let s = 0; for (let i = from; i < to; i++) s += x[i] ** 2; return Math.sqrt(s / (to - from)); };

const bed = new Float32Array(N * 2);
if (redline) {
  const start = Math.floor((56.27 + 4 * 0.4807) * RATE) * 2, song = load("music/redline.m4a", 2), vocals = load("music/redline-vocals.flac", 2), out = hold(...VOCALS_OUT, 0.9, 0.9);
  for (let i = 0; i < N; i++) {
    const cut = 1 - gain(-VOCAL_CUT * out(i / RATE));
    for (let c = 2 * i; c < 2 * i + 2; c++) bed[c] = song[start + c] - vocals[start + c] * cut;
  }
} else {
  // Four bars come out on a bar line inside a repeating section, so the drops land on scene cuts.
  const song = load("music/heart-on-red.mp3", 2), join = Math.round((52.875 - 40.635) * RATE), half = Math.round(0.012 * RATE), from = Math.round(40.635 * RATE), gap = Math.round(8.16 * RATE);
  for (let i = 0; i < N; i++) {
    const k = Math.min(1, Math.max(0, (i - join + half) / (2 * half)));
    for (const c of [0, 1]) bed[2 * i + c] = Math.cos(k * Math.PI / 2) * song[2 * (from + i) + c] + Math.sin(k * Math.PI / 2) * (song[2 * (from + gap + i) + c] ?? 0);
  }
}
for (let i = 0; i < N; i++) {
  const t = i / RATE, fade = Math.min(1, t / 0.12) * Math.cos(Math.min(1, Math.max(0, (t - END + 3.2) / 3.1)) * Math.PI / 2) ** 1.2;
  bed[2 * i] *= fade; bed[2 * i + 1] *= fade;
}
const bedGain = gain(-17) / rms(bed);
for (let i = 0; i < bed.length; i++) bed[i] *= bedGain;

const voice = new Float32Array(N), speech = {};
for (const [id, at] of VOICES) {
  const x = load(`voices/${id}.wav`, 1), loud = x.filter(v => Math.abs(v) > 0.02), g = gain(VOICE_LEVEL) / rms(loud), from = Math.floor(at * RATE);
  let first = -1, last = 0;
  for (let i = 0; i < x.length; i++) { const v = x[i] * g; voice[from + i] += v; if (Math.abs(v) > 0.02) { if (first < 0) first = i; last = i; } }
  speech[id] = [at + first / RATE, at + last / RATE];
}

/** First-order 1.5-4 kHz Butterworth band-pass, run forwards and backwards so it adds no delay. */
const speechBand = x => {
  const [w1, w2] = [1500, 4000].map(f => 2 * RATE * Math.tan(Math.PI * f / RATE)), k = 2 * RATE, bw = w2 - w1, w0 = w1 * w2, a0 = k * k + bw * k + w0;
  const b0 = bw * k / a0, a1 = 2 * (w0 - k * k) / a0, a2 = (k * k - bw * k + w0) / a0, y = Float64Array.from(x);
  for (const c of [0, 1]) for (const dir of [1, -1]) {
    let s1 = 0, s2 = 0;
    for (let j = 0, i = dir > 0 ? c : 2 * (N - 1) + c; j < N; j++, i += 2 * dir) { const v = y[i], o = b0 * v + s1; s1 = -a1 * o + s2; s2 = -b0 * v - a2 * o; y[i] = o; }
  }
  return y;
};
const line = hold(speech.driver[0], speech.answer[1], 0.7, 1), caution = hold(...speech.caution, 0.7, 1), mid = speechBand(bed);
const ducked = new Float32Array(N * 2), mix = new Float32Array(N * 2);
for (let i = 0; i < N; i++) {
  const t = i / RATE, l = line(t), c = caution(t), dip = 1 - gain(-MID_DIP * (l + c)), duck = gain(-LINE_DUCK * l - CAUTION_DUCK * c);
  for (let j = 2 * i; j < 2 * i + 2; j++) { ducked[j] = (bed[j] - mid[j] * dip) * duck; mix[j] = ducked[j] + voice[i]; }
}

/** 4x oversampling filter: 81-tap Kaiser-windowed sinc, split into one short filter per phase. */
const phases = (() => {
  const bessel = x => { let s = 1, term = 1; for (let k = 1; k < 25; k++) { term *= (x / 2 / k) ** 2; s += term; } return s; };
  const h = Array.from({ length: 81 }, (_, i) => { const n = i - 40, u = Math.PI * n / 4; return (n ? Math.sin(u) / u : 1) * bessel(5 * Math.sqrt(1 - (n / 40) ** 2)); });
  const sum = h.reduce((a, b) => a + b) / 4;
  return [0, 1, 2, 3].map(p => h.map(v => v / sum).filter((_, i) => i % 4 === p));
})();
/** True peak at each sample, loudest channel. Scales with the signal, so it is measured once. */
const truePeaks = (() => {
  const out = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let top = 0;
    for (let c = 0; c < 2; c++) for (const taps of phases) {
      let s = 0;
      for (let k = 0; k < taps.length; k++) { const j = i + 10 - k; if (j >= 0 && j < N) s += taps[k] * mix[2 * j + c]; }
      if (Math.abs(s) > top) top = Math.abs(s);
    }
    out[i] = top;
  }
  return out;
})();

/** Look-ahead limiter. Returns the gain reduction in dB at each sample. */
const limiting = (db, ceiling) => {
  const half = 120, over = new Float32Array(N), held = new Float64Array(N), out = new Float32Array(N), release = Math.exp(-1 / (0.15 * RATE));
  for (let i = 0; i < N; i++) over[i] = Math.max(0, toDb(truePeaks[i] * gain(db)) - ceiling);
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  for (let i = 0, next = 0; i < N; i++) {
    for (; next <= Math.min(N - 1, i + half); next++) { while (tail > head && over[queue[tail - 1]] <= over[next]) tail--; queue[tail++] = next; }
    while (queue[head] < i - half) head++;
    held[i] = Math.max(over[queue[head]], i ? held[i - 1] * release : 0);
  }
  let sum = 0;
  for (let i = -half; i < N + half; i++) {
    if (i + half < N) sum += held[Math.max(0, i + half)] ?? 0;
    if (i - half - 1 >= 0) sum -= held[i - half - 1];
    if (i >= 0 && i < N) out[i] = Math.max(0, sum / (2 * half + 1));
  }
  return out;
};

mkdirSync(`${PROJECT}/assets`, { recursive: true });
const file = `${PROJECT}/assets/mix.mp3`, [raw] = loudness(RAW, bytes(mix)), top = toDb(truePeaks.reduce((a, b) => Math.max(a, b)));
let ceiling = -1.5, reduction, result;
for (let attempt = 0; attempt < 6; attempt++) {
  let level = LOUDNESS - raw, master;
  for (let k = 0; k < 3; k++) {
    level = Math.max(Math.min(level, ceiling + MAX_LIMITING - top), QUIETEST - raw);
    reduction = limiting(level, ceiling);
    master = mix.map((v, i) => v * gain(level - reduction[i >> 1]));
    const [now] = loudness(RAW, bytes(master));
    if (Math.abs(LOUDNESS - now) <= 0.1) break;
    level += LOUDNESS - now;
  }
  ffmpeg(["-v", "error", "-y", ...RAW, "-c:a", "libmp3lame", "-b:a", "256k", file], bytes(master));
  result = loudness(["-i", file]);
  if (result[1] <= MP3_PEAK) break;
  ceiling -= result[1] - MP3_PEAK + 0.1;
}
if (result[1] > MP3_PEAK) throw new Error(`mp3 true peak ${result[1]} dBTP still above ${MP3_PEAK}`);

console.log(`${file}: ${result[0]} LUFS, ${result[1]} dBTP, limiter max ${reduction.reduce((a, b) => Math.max(a, b)).toFixed(2)} dB`);
for (const [id, [a, b]] of Object.entries(speech)) {
  const from = Math.floor(a * RATE), to = Math.floor(b * RATE), v = toDb(rms(voice, from, to)), music = toDb(rms(ducked, 2 * from, 2 * to));
  console.log(`${id} ${a.toFixed(2)}-${b.toFixed(2)} s: voice ${v.toFixed(1)}, music ${music.toFixed(1)}, gap ${(v - music).toFixed(1)} dB`);
}
