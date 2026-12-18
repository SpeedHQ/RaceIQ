import { afterEach, describe, expect, test } from "bun:test";
import { publish, publishTransient, subscribe, type PipelineEvent } from "../../index";

const unsubscribers: Array<() => void> = [];
const track = (unsubscribe: () => void) => { unsubscribers.push(unsubscribe); return unsubscribe; };
afterEach(() => { for (const unsubscribe of unsubscribers.splice(0)) unsubscribe(); });

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const durableEvent = (type: string): PipelineEvent => ({ id: "1", source: "race-strategy", type, durable: true, sessionId: 1, lap: 2, createdAt: new Date().toISOString(), payload: {} });

describe("event bus", () => {
  test("subscribe filters by source, type and durability", async () => {
    const all: string[] = [];
    const strategyOnly: string[] = [];
    const pitOnly: string[] = [];
    const durableOnly: string[] = [];
    track(subscribe({}, (event) => all.push(event.type)));
    track(subscribe({ source: "race-strategy" }, (event) => strategyOnly.push(event.type)));
    track(subscribe({ type: "pit-stop" }, (event) => pitOnly.push(event.type)));
    track(subscribe({ durable: true }, (event) => durableOnly.push(event.type)));

    publish(durableEvent("pit-stop"));
    publish(durableEvent("off-plan"));
    publishTransient("race-engineer", "trigger-batch", { n: 1 });
    await settle();

    expect(all).toEqual(["pit-stop", "off-plan", "trigger-batch"]);
    expect(strategyOnly).toEqual(["pit-stop", "off-plan"]);
    expect(pitOnly).toEqual(["pit-stop"]);
    expect(durableOnly).toEqual(["pit-stop", "off-plan"]);
  });

  test("transient events are non-durable, sequenced and sessionless by default", async () => {
    const received: PipelineEvent[] = [];
    track(subscribe({ durable: false }, (event) => received.push(event)));
    const first = publishTransient("race-engineer", "trigger-batch", { a: 1 });
    const second = publishTransient("race-engineer", "trigger-batch", { a: 2 }, 7, 3);
    await settle();
    expect(received).toEqual([first, second]);
    expect(first).toMatchObject({ durable: false, sessionId: null, lap: null, source: "race-engineer", type: "trigger-batch" });
    expect(second).toMatchObject({ sessionId: 7, lap: 3 });
    expect(first.id).not.toBe(second.id);
    expect(first.id.startsWith("race-engineer:trigger-batch:")).toBe(true);
  });

  test("a throwing listener does not block others and unsubscribe stops delivery", async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const received: string[] = [];
      track(subscribe({}, () => { throw new Error("boom"); }));
      const stop = subscribe({}, (event) => received.push(event.type));
      publish(durableEvent("a"));
      await settle();
      stop();
      publish(durableEvent("b"));
      await settle();
      expect(received).toEqual(["a"]);
    } finally {
      console.error = original;
    }
  });
});
