import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { VOICE_CHAT_SAMPLE_RATE } from "@raceiq/shared/platform/voice-chat/protocol";
import { bpeVocabFromTokens, hotwords, KEY_TERM_BOOST, modelAlphabet } from "./key-terms";
import { VAD_WINDOW_SAMPLES, type SpeechEngine } from "./speech-engine";

interface SherpaStream {
  acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void;
}

interface SherpaRuntime {
  version: string;
  OfflineRecognizer: new (config: object) => {
    createStream(hotwords?: string): SherpaStream;
    decodeAsync(stream: SherpaStream): Promise<{ text: string }>;
  };
  Vad: new (config: object, bufferSizeInSeconds: number) => {
    acceptWaveform(samples: Float32Array): void;
    isDetected(): boolean;
    isEmpty(): boolean;
    pop(): void;
    reset(): void;
  };
}

const DECODE_THREADS = 2;
const END_OF_SPEECH_SILENCE_SECONDS = 0.5;
const PAUSE_SILENCE_SECONDS = 0.15;
// One window: resumed speech must end a pause at once, or a short word after it would be lost.
const RESUMED_SPEECH_SECONDS = VAD_WINDOW_SAMPLES / VOICE_CHAT_SAMPLE_RATE;

function loadRuntime(directory: string): SherpaRuntime {
  // Platform-specific native addon downloaded on demand: it is not part of the app, so it cannot be imported statically.
  return createRequire(join(directory, "load.js"))("sherpa-onnx-node") as SherpaRuntime;
}

export function createSherpaEngine(): SpeechEngine {
  let loaded: { directory: string; runtime: SherpaRuntime } | undefined;
  const sherpa = (directory: string) => {
    if (loaded?.directory !== directory) loaded = { directory, runtime: loadRuntime(directory) };
    return loaded.runtime;
  };

  return {
    version: (directory) => sherpa(directory).version,
    load({ directory, vad, runtime }) {
      const { OfflineRecognizer, Vad } = sherpa(runtime);
      const file = (name: string) => join(directory, name);
      const tokens = readFileSync(file("tokens.txt"), "utf8");
      if (!existsSync(file("bpe.vocab"))) {
        // A kill or full disk must not leave a truncated vocabulary that silently disables key terms.
        writeFileSync(file("bpe.vocab.tmp"), bpeVocabFromTokens(tokens));
        renameSync(file("bpe.vocab.tmp"), file("bpe.vocab"));
      }
      const alphabet = modelAlphabet(tokens);
      const recognizer = new OfflineRecognizer({
        featConfig: { sampleRate: VOICE_CHAT_SAMPLE_RATE, featureDim: 80 },
        modelConfig: {
          transducer: { encoder: file("encoder.int8.onnx"), decoder: file("decoder.int8.onnx"), joiner: file("joiner.int8.onnx") },
          tokens: file("tokens.txt"),
          modelType: "nemo_transducer",
          modelingUnit: "bpe",
          bpeVocab: file("bpe.vocab"),
          numThreads: DECODE_THREADS,
          provider: "cpu",
        },
        decodingMethod: "modified_beam_search",
        maxActivePaths: 4,
        hotwordsScore: KEY_TERM_BOOST,
      });
      return {
        createDetector() {
          const create = (minSpeechDuration: number, minSilenceDuration: number) =>
            new Vad(
              {
                sileroVad: {
                  model: vad,
                  threshold: 0.5,
                  minSpeechDuration,
                  minSilenceDuration,
                  maxSpeechDuration: 120,
                  windowSize: VAD_WINDOW_SAMPLES,
                },
                sampleRate: VOICE_CHAT_SAMPLE_RATE,
                numThreads: 1,
                provider: "cpu",
              },
              120,
            );
          const speech = create(0.25, END_OF_SPEECH_SILENCE_SECONDS);
          const pause = create(RESUMED_SPEECH_SECONDS, PAUSE_SILENCE_SECONDS);
          return {
            accept(window) {
              speech.acceptWaveform(window);
              pause.acceptWaveform(window);
              const speaking = speech.isDetected();
              const ended = !speech.isEmpty();
              while (!speech.isEmpty()) speech.pop();
              while (!pause.isEmpty()) pause.pop();
              return { speaking, paused: !pause.isDetected(), ended };
            },
            reset() {
              speech.reset();
              pause.reset();
            },
          };
        },
        createDecoder(keyTerms) {
          const terms = hotwords(keyTerms, alphabet);
          return async (samples) => {
            const stream = recognizer.createStream(terms);
            stream.acceptWaveform({ samples, sampleRate: VOICE_CHAT_SAMPLE_RATE });
            return (await recognizer.decodeAsync(stream)).text.trim();
          };
        },
      };
    },
  };
}
