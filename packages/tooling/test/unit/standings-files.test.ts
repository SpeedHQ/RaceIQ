import { expect, test } from "bun:test";
import { newestVisualCppFolder } from "../../desktop/standings-files";

const FILES = ["msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll"];

function folder(version: string, toolset: string): string {
  return `C:\\Visual Studio\\VC\\Redist\\MSVC\\${version}\\x64\\Microsoft.${toolset}.CRT`;
}

function dlls(directory: string, files = FILES): string[] {
  return files.map((file) => `${directory}\\${file}`);
}

test("the newest Visual C++ runtime is bundled, compared by number", () => {
  const newest = folder("14.100.1", "VC145");
  expect(newestVisualCppFolder([...dlls(folder("14.44.35112", "VC143")), ...dlls(newest), ...dlls(folder("14.51.36231", "VC145"))])).toBe(newest);
});

test("a folder without every needed DLL is skipped", () => {
  const complete = folder("14.44.35112", "VC143");
  expect(newestVisualCppFolder([...dlls(folder("14.51.36231", "VC145"), FILES.slice(1)), ...dlls(complete)])).toBe(complete);
});

test("a runtime older than the toolset of ONNX Runtime is never bundled", () => {
  expect(newestVisualCppFolder(dlls(folder("14.29.30133", "VC142")))).toBeNull();
  expect(newestVisualCppFolder([])).toBeNull();
});
