import { describe, expect, test } from "bun:test";
import { MAX_SPEECH_CHARS, SentenceSplitter } from "../../ui/ai-chat/voice/sentences";
import { INITIAL_TURN, reduceTurn, type TurnEvent, type TurnState } from "../../ui/ai-chat/voice/turn-machine";

describe("sentence splitting", () => {
  test("releases each sentence once while the reply streams", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("Brake later at turn 3")).toEqual([]);
    expect(splitter.push("Brake later at turn 3. You gain 0.")).toEqual(["Brake later at turn 3."]);
    expect(splitter.push("Brake later at turn 3. You gain 0.2 seconds", true)).toEqual(["You gain 0.2 seconds"]);
  });

  test("speaks prose but not code, tables or Markdown", () => {
    const splitter = new SentenceSplitter();
    const reply = "## Summary\n- **Trail brake** into [Eau Rouge](https://example.com).\n```ts\nconst a = 1.\n```\n| Lap | Time |\n|---|---|\n| 1 | 90 |\nDone.";
    expect(splitter.push(reply, true)).toEqual(["Summary", "Trail brake into Eau Rouge.", "Done."]);
  });

  test("holds back an unfinished code block", () => {
    expect(new SentenceSplitter().push("Here.\n```\nsecret. code.\n")).toEqual(["Here."]);
  });

  test("splits long sentences at a clause, then at a word", () => {
    const clause = `${"word ".repeat(60).trim()}, ${"tail ".repeat(60).trim()}.`;
    const [first, second] = new SentenceSplitter().push(clause, true);
    expect(first.endsWith("word,")).toBe(true);
    expect(second.startsWith("tail")).toBe(true);
    const words = new SentenceSplitter().push("speed ".repeat(120), true);
    expect(words.every((part) => part.length <= MAX_SPEECH_CHARS && part.split(" ").every((word) => word === "speed"))).toBe(true);
    expect(words.join(" ")).toBe("speed ".repeat(120).trim());
  });
});

describe("turn transitions", () => {
  function run(events: TurnEvent[], from: TurnState = INITIAL_TURN) {
    let state = from;
    const effects = events.flatMap((event) => {
      const result = reduceTurn(state, event);
      state = result.state;
      return result.effects;
    });
    return { state, effects };
  }
  const listening = run([{ type: "start", mode: "auto" }, { type: "ready" }]).state;
  const speaking = run([{ type: "speech-start", utterance: 1 }, { type: "final", utterance: 1, text: "How was my lap?" }, { type: "reply-audio" }], listening).state;

  test("a finished utterance sends once and an empty one sends nothing", () => {
    expect(speaking.phase).toBe("speaking");
    const empty = run([{ type: "speech-start", utterance: 2 }, { type: "final", utterance: 2, text: "  " }], listening);
    expect(empty).toEqual({ state: listening, effects: [] });
    expect(run([{ type: "reply-done" }], speaking).state.phase).toBe("listening");
  });

  test("interrupting cancels the reply and sends the new turn", () => {
    const result = run([{ type: "speech-start", utterance: 2 }, { type: "interrupt" }, { type: "final", utterance: 2, text: "Stop, what about sector two?" }], speaking);
    expect(result.effects).toEqual([{ type: "cancel" }, { type: "send", text: "Stop, what about sector two?" }]);
    expect(result.state.phase).toBe("thinking");
  });

  test("speech over a reply that never interrupts is dropped, even if it ends later", () => {
    const result = run([{ type: "speech-start", utterance: 2 }, { type: "reply-done" }, { type: "final", utterance: 2, text: "echo" }], speaking);
    expect(result.effects).toEqual([]);
    expect(result.state.phase).toBe("listening");
  });

  test("failure and stop release the microphone", () => {
    expect(run([{ type: "fail", error: "mic-lost" }], speaking)).toMatchObject({ state: { phase: "error", error: "mic-lost" }, effects: [{ type: "release" }] });
    expect(run([{ type: "stop" }], speaking)).toMatchObject({ state: { phase: "off" }, effects: [{ type: "release" }] });
    expect(run([{ type: "ready" }], run([{ type: "stop" }], speaking).state).state.phase).toBe("off");
  });
});
