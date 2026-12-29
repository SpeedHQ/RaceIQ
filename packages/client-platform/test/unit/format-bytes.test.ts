import { describe, expect, test } from "bun:test";

import { formatBytes } from "../../src/format/format-bytes";

describe("formatBytes", () => {
  test("uses the largest unit with one decimal up to MB", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
  });

  test("switches units at exact boundaries and uses two decimals for GB", () => {
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024 * 1024 - 1)).toBe("1024.0 KB");
    expect(formatBytes(1024 ** 3)).toBe("1.00 GB");
  });
});
