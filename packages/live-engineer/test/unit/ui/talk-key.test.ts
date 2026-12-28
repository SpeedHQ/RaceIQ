import { expect, test } from "bun:test";
import { hotkeyFromEvent } from "@raceiq/runtime-config/overlay-hotkey-event";
import { listenForTalkKey } from "../../../ui/radio/talk-key";
import { readTalkKey } from "../../../ui/settings/TalkKeySetting";

const NO_MODIFIERS = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };

function keyboard(key: string) {
  const target = new EventTarget();
  const held: boolean[] = [];
  const stop = listenForTalkKey(target as unknown as Window, key, (value) => held.push(value));
  const send = (type: "keydown" | "keyup" | "blur", init: { code?: string; repeat?: boolean; typing?: boolean; altKey?: boolean } = {}) => {
    const { typing = false, ...rest } = init;
    const event = Object.assign(new Event(type, { cancelable: true }), { ...NO_MODIFIERS, code: "", repeat: false, ...rest });
    Object.defineProperty(event, "target", { value: { closest: () => (typing ? {} : null) } });
    target.dispatchEvent(event);
    return event;
  };
  return { held, stop, send };
}

test("holding the key talks once and letting go stops", () => {
  const { held, send } = keyboard("V");
  send("keydown", { code: "KeyV" });
  send("keydown", { code: "KeyV", repeat: true });
  send("keyup", { code: "KeyV" });
  expect(held).toEqual([true, false]);
});

test("the key is ordinary text while typing in a field", () => {
  const { held, send } = keyboard("V");
  expect(send("keydown", { code: "KeyV", typing: true }).defaultPrevented).toBe(false);
  send("keyup", { code: "KeyV", typing: true });
  expect(held).toEqual([]);
});

test("the exact combination is needed, and releasing its main key is enough to stop", () => {
  const { held, send } = keyboard("Alt+F13");
  send("keydown", { code: "F13" });
  expect(held).toEqual([]);
  send("keydown", { code: "F13", altKey: true });
  send("keyup", { code: "F13" });
  expect(held).toEqual([true, false]);
});

test("losing focus or ending the listener releases a held key", () => {
  const { held, stop, send } = keyboard("V");
  send("keydown", { code: "KeyV" });
  send("blur");
  send("keydown", { code: "KeyV" });
  stop();
  expect(held).toEqual([true, false, true, false]);
});

test("recording accepts single keys, waits on modifiers and refuses keys the overlays use", () => {
  const press = (key: string, code: string, modifiers = {}) => readTalkKey({ ...NO_MODIFIERS, key, code, ...modifiers }, "Alt+1");
  expect(hotkeyFromEvent({ ...NO_MODIFIERS, code: "F13" })).toBe("F13");
  expect(press("v", "KeyV")).toEqual({ key: "V" });
  expect(press("Control", "ControlLeft", { ctrlKey: true })).toBeNull();
  expect(press(" ", "Space")).toEqual({ problem: "race_engineer_talk_key_bad_key" });
  expect(press("1", "Digit1", { altKey: true })).toEqual({ problem: "race_engineer_talk_key_reserved" });
  expect(press("O", "KeyO", { ctrlKey: true, shiftKey: true })).toEqual({ problem: "race_engineer_talk_key_reserved" });
});
