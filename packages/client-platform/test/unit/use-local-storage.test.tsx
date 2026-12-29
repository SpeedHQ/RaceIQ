import { act, renderHook } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { useLocalStorage } from "../../src/hooks/useLocalStorage";

afterEach(() => localStorage.clear());

test("a stored choice survives a reload, and unreadable data gives the default", () => {
  const first = renderHook(() => useLocalStorage("folded", false));
  expect(first.result.current[0]).toBe(false);
  act(() => first.result.current[1](true));
  first.unmount();
  expect(renderHook(() => useLocalStorage("folded", false)).result.current[0]).toBe(true);
  localStorage.setItem("broken", "{");
  expect(renderHook(() => useLocalStorage("broken", "default")).result.current[0]).toBe("default");
});
