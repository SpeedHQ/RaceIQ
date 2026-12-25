const HALF_TAPS = 16;

/** Streaming windowed-sinc resampler to signed 16-bit PCM. */
export class Resampler {
  private readonly step: number;
  private readonly cutoff: number;
  private readonly radius: number;
  private buffer: Float32Array = new Float32Array(0);
  private position: number;

  constructor(inputRate: number, outputRate: number) {
    this.step = inputRate / outputRate;
    this.cutoff = Math.min(1, outputRate / inputRate) * 0.95;
    this.radius = Math.ceil(HALF_TAPS / this.cutoff);
    this.position = 0;
  }

  push(input: Float32Array): Int16Array<ArrayBuffer> {
    const buffer = new Float32Array(this.buffer.length + input.length);
    buffer.set(this.buffer);
    buffer.set(input, this.buffer.length);
    const count = Math.max(0, Math.ceil((buffer.length - this.radius - this.position) / this.step));
    const output = new Int16Array(count);
    for (let index = 0; index < count; index += 1) {
      const center = this.position + index * this.step;
      let sum = 0;
      let weight = 0;
      for (let tap = Math.max(0, Math.ceil(center - this.radius)); tap <= center + this.radius && tap < buffer.length; tap += 1) {
        const distance = tap - center;
        const angle = Math.PI * this.cutoff * distance;
        const window = 0.5 + 0.5 * Math.cos((Math.PI * distance) / this.radius);
        const coefficient = (angle === 0 ? 1 : Math.sin(angle) / angle) * window;
        sum += buffer[tap] * coefficient;
        weight += coefficient;
      }
      output[index] = Math.round(Math.max(-1, Math.min(1, sum / weight)) * 32767);
    }
    const consumed = this.position + count * this.step;
    const drop = Math.max(0, Math.min(buffer.length, Math.floor(consumed) - this.radius));
    this.buffer = buffer.slice(drop);
    this.position = consumed - drop;
    return output;
  }
}
