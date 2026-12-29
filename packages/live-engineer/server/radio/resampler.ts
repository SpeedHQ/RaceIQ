const ZERO_CROSSINGS = 16;
const PHASES = 256;
const KAISER_BETA = 8;

interface Kernel {
  halfWidth: number;
  weights: Float32Array;
}

const kernels = new Map<number, Kernel>();

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; term > sum * 1e-10; k += 1) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

function createKernel(cutoff: number): Kernel {
  const halfWidth = Math.ceil(ZERO_CROSSINGS / cutoff);
  const taps = halfWidth * 2;
  const weights = new Float32Array((PHASES + 1) * taps);
  const windowScale = 1 / besselI0(KAISER_BETA);
  for (let phase = 0; phase <= PHASES; phase += 1) {
    const row = phase * taps;
    let sum = 0;
    for (let tap = 0; tap < taps; tap += 1) {
      const distance = tap - halfWidth + 1 - phase / PHASES;
      const angle = Math.PI * cutoff * distance;
      const sinc = angle === 0 ? 1 : Math.sin(angle) / angle;
      const window = besselI0(KAISER_BETA * Math.sqrt(Math.max(0, 1 - (distance / halfWidth) ** 2))) * windowScale;
      const weight = sinc * window;
      weights[row + tap] = weight;
      sum += weight;
    }
    for (let tap = 0; tap < taps; tap += 1) weights[row + tap] /= sum;
  }
  return { halfWidth, weights };
}

function kernelFor(cutoff: number): Kernel {
  let kernel = kernels.get(cutoff);
  if (!kernel) {
    kernel = createKernel(cutoff);
    kernels.set(cutoff, kernel);
  }
  return kernel;
}

/** Reads samples at any fractional position, so a line is resampled only as it plays. */
export class Resampler {
  /** Input samples per output sample. */
  readonly step: number;
  private readonly samples: Float32Array;
  private readonly kernel: Kernel;

  constructor(samples: Float32Array, inputRate: number, outputRate: number) {
    this.samples = samples;
    this.step = inputRate / outputRate;
    this.kernel = kernelFor(Math.min(1, outputRate / inputRate));
  }

  sampleAt(position: number): number {
    const { samples } = this;
    const { halfWidth, weights } = this.kernel;
    const taps = halfWidth * 2;
    const base = Math.floor(position);
    const phasePosition = (position - base) * PHASES;
    const phase = Math.floor(phasePosition);
    const blend = phasePosition - phase;
    const row = phase * taps;
    const first = base - halfWidth + 1;
    const from = Math.max(0, -first);
    const to = Math.min(taps, samples.length - first);
    let sum = 0;
    for (let tap = from; tap < to; tap += 1) {
      const weight = weights[row + tap];
      sum += samples[first + tap] * (weight + (weights[row + taps + tap] - weight) * blend);
    }
    return sum;
  }
}
