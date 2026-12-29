const FRAME_SAMPLES = 1024;

class VoiceCapture extends AudioWorkletProcessor {
  frame = new Float32Array(FRAME_SAMPLES);
  length = 0;

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    this.frame.set(input, this.length);
    this.length += input.length;
    if (this.length === FRAME_SAMPLES) {
      this.port.postMessage(this.frame, [this.frame.buffer]);
      this.frame = new Float32Array(FRAME_SAMPLES);
      this.length = 0;
    }
    return true;
  }
}

registerProcessor("raceiq-voice-capture", VoiceCapture);
