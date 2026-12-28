import { describe, test, expect } from "bun:test";
import { classifyMesh } from "@raceiq/scene-3d/wireframe/classify-mesh"

// Real mesh names from the Aston Martin Vantage GT3 GLB: Object_94 is a wheel, Object_9 is body.
const WHEEL_MESH = "Object_94";
const BODY_MESH = "Object_9";

describe("classifyMesh", () => {
  test.each([
    ["hidden", false, "remove", "remove"],
    ["solid", false, "remove", "solid"],
    ["wire", false, "wire", "wire"],
    ["wire", true, "remove", "wire"],
  ] as const)("%s mode, hideModelWheels=%s: wheel→%s, body→%s", (mode, hideModelWheels, wheel, body) => {
    expect(classifyMesh(WHEEL_MESH, mode, hideModelWheels)).toBe(wheel);
    expect(classifyMesh(BODY_MESH, mode, hideModelWheels)).toBe(body);
  });

  describe("custom solidHiddenMeshes", () => {
    const customHidden = [68, 69, 70];

    test("uses custom set instead of defaults", () => {
      expect(classifyMesh("Object_68", "solid", false, customHidden)).toBe("remove");
      expect(classifyMesh("Object_69", "solid", false, customHidden)).toBe("remove");
      expect(classifyMesh("Object_70", "solid", false, customHidden)).toBe("remove");
    });

    test("default wheel meshes are NOT removed when custom set is provided", () => {
      expect(classifyMesh("Object_94", "solid", false, customHidden)).toBe("solid");
      expect(classifyMesh("Object_211", "solid", false, customHidden)).toBe("solid");
    });

    test("empty custom array falls back to defaults", () => {
      expect(classifyMesh("Object_94", "solid", false, [])).toBe("remove");
      expect(classifyMesh("Object_211", "solid", false, [])).toBe("remove");
    });
  });

  describe("specific wheel meshes from Aston Martin GT3", () => {
    const knownWheelNumbers = [94, 125, 126, 161, 183, 184, 211, 212, 214, 215, 217, 219];

    test("all known wheel/rim/disc meshes are removed in solid mode", () => {
      for (const num of knownWheelNumbers) {
        const result = classifyMesh(`Object_${num}`, "solid", false);
        expect(result).toBe("remove");
      }
    });

    test("all known wheel/rim/disc meshes are removed in wire+analyse mode", () => {
      for (const num of knownWheelNumbers) {
        const result = classifyMesh(`Object_${num}`, "wire", true);
        expect(result).toBe("remove");
      }
    });
  });
});
