import { expect, test } from "bun:test";
import { withoutToolMarkup } from "../../../src/runtime/race-engineer-answer";

const spoken = (...parts: string[]): string => { const plain = withoutToolMarkup(); return parts.map(plain).join(""); };

test("a tool call written as text is never read aloud", () => {
  expect(spoken("Gap is ", "2.1 ", "seconds.")).toBe("Gap is 2.1 seconds.");
  expect(spoken("Let me check.\n<", "｜DSML｜ invoke name=", "\"get_gaps\">")).toBe("Let me check.\n");
  expect(spoken("under <", "2 seconds")).toBe("under <2 seconds");
});
