import { RADIO_AUDIO_SAMPLE_RATE } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";

const THRESHOLD_DB = -24;
const KNEE_DB = 12;
const RATIO = 6;
const ATTACK_S = 0.003;
const RELEASE_S = 0.12;

// Web Audio leaves the envelope shape to the browser. These values match Chromium, which voiced the radio before.
const LOOKAHEAD_S = 0.006;
const DIVISION_FRAMES = 32;
const DETECTOR_RELEASE_S = 0.0025;
const SILENCE = 0.0001;
const RELEASE_STEP_DB = 5;
const RELEASE_ZONES: readonly number[] = [0.09, 0.16, 0.42, 0.98];
const RELEASE_POLYNOMIAL: readonly (readonly number[])[] = [
  [1, 0, 0, 0],
  [-1.5788320352845888, 2.3305837032074286, -0.9141194204840429, 0.1623677525612032],
  [0.5334142869106424, -1.272736789213631, 0.9258856042207512, -0.18656310191776226],
  [0.08783463138207234, -0.1694162967925622, 0.08588057951595272, -0.00429891410546283],
  [-0.042416883008123074, 0.1115693827987602, -0.09764676325265872, 0.028494263462021576],
];

export const COMPRESSOR_DELAY_FRAMES = Math.round(LOOKAHEAD_S * RADIO_AUDIO_SAMPLE_RATE);

const toLinear = (db: number): number => 10 ** (db / 20);
const toDb = (linear: number): number => 20 * Math.log10(linear);

const LINEAR_THRESHOLD = toLinear(THRESHOLD_DB);
const KNEE_END_DB = THRESHOLD_DB + KNEE_DB;
const KNEE_END = toLinear(KNEE_END_DB);

const kneeCurve = (x: number, k: number): number =>
  x < LINEAR_THRESHOLD ? x : LINEAR_THRESHOLD + (1 - Math.exp(-k * (x - LINEAR_THRESHOLD))) / k;

/** Finds the knee whose slope reaches 1/ratio exactly where the straight section begins. */
function solveKnee(): number {
  const nudged = KNEE_END * 1.001;
  let low = 0.1;
  let high = 10_000;
  let k = 5;
  for (let step = 0; step < 15; step += 1) {
    const slope = toDb(kneeCurve(nudged, k) / kneeCurve(KNEE_END, k)) / toDb(nudged / KNEE_END);
    if (slope < 1 / RATIO) high = k;
    else low = k;
    k = Math.sqrt(low * high);
  }
  return k;
}

const KNEE = solveKnee();
const KNEE_END_OUTPUT_DB = toDb(kneeCurve(KNEE_END, KNEE));

const compressionCurve = (x: number): number =>
  x < KNEE_END ? kneeCurve(x, KNEE) : toLinear(KNEE_END_OUTPUT_DB + (toDb(x) - KNEE_END_DB) / RATIO);

const AUTOMATIC_MAKEUP = (1 / compressionCurve(1)) ** 0.6;
const ATTACK_FRAMES = ATTACK_S * RADIO_AUDIO_SAMPLE_RATE;
const DETECTOR_RELEASE_FRAMES = DETECTOR_RELEASE_S * RADIO_AUDIO_SAMPLE_RATE;
const RELEASE_COEFFICIENTS = RELEASE_POLYNOMIAL.map((row) =>
  row.reduce((sum, weight, zone) => sum + weight * RELEASE_ZONES[zone] * RELEASE_S * RADIO_AUDIO_SAMPLE_RATE, 0));

function releaseRate(compressionDiffDb: number): number {
  const x = 0.25 * (Math.min(0, Math.max(-12, compressionDiffDb)) + 12);
  const [a, b, c, d, e] = RELEASE_COEFFICIENTS;
  return toLinear(RELEASE_STEP_DB / (a + x * (b + x * (c + x * (d + x * e)))));
}

/** The Web Audio DynamicsCompressorNode, including its automatic makeup gain and lookahead delay. */
export class RadioCompressor {
  private readonly delay = new Float32Array(COMPRESSOR_DELAY_FRAMES);
  private delayIndex = 0;
  private detector = 1;
  private gain = 1;
  private maxAttackDiffDb = -1;

  process(samples: Float32Array): void {
    for (let start = 0; start < samples.length; start += DIVISION_FRAMES) {
      this.processDivision(samples, start, Math.min(samples.length, start + DIVISION_FRAMES));
    }
  }

  private processDivision(samples: Float32Array, start: number, end: number): void {
    const { delay } = this;
    const targetGain = Math.asin(this.detector) / (Math.PI / 2);
    const releasing = targetGain > this.gain;
    const rate = this.envelopeRate(targetGain, releasing);
    let { delayIndex, detector, gain } = this;
    for (let index = start; index < end; index += 1) {
      const input = samples[index];
      const level = Math.abs(input);
      const attenuation = level <= SILENCE ? 1 : compressionCurve(level) / level;
      if (attenuation > detector) {
        const attenuationDb = Math.max(2, -toDb(attenuation));
        detector += (attenuation - detector) * (toLinear(attenuationDb / DETECTOR_RELEASE_FRAMES) - 1);
      } else {
        detector = attenuation;
      }
      detector = Math.min(1, detector);
      gain = releasing ? Math.min(1, gain * rate) : gain + (targetGain - gain) * rate;
      samples[index] = delay[delayIndex] * AUTOMATIC_MAKEUP * Math.sin((Math.PI / 2) * gain);
      delay[delayIndex] = input;
      delayIndex = delayIndex + 1 === delay.length ? 0 : delayIndex + 1;
    }
    this.delayIndex = delayIndex;
    this.detector = detector;
    this.gain = gain;
  }

  private envelopeRate(targetGain: number, releasing: boolean): number {
    const compressionDiffDb = toDb(this.gain / targetGain);
    if (releasing) {
      this.maxAttackDiffDb = -1;
      return releaseRate(compressionDiffDb);
    }
    this.maxAttackDiffDb = Math.max(this.maxAttackDiffDb, compressionDiffDb);
    return 1 - (0.25 / Math.max(0.5, this.maxAttackDiffDb)) ** (1 / ATTACK_FRAMES);
  }
}
