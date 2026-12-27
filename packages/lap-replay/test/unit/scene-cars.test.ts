import { expect, test } from "bun:test";
import { openScene } from "../support/scene-runtime";

const wheels = { aWheelCount: "4", bWheelCount: "4" };

test.each([
  { gameId: "ac-evo", api: "/api/replay/evo-scene/car.glb" },
  { gameId: "fm-2023", api: "/api/replay/fm-scene/car.glb" },
] as const)("$gameId asks for each lap's installed car first, and drives the catalog car on virtual wheels when it is not installed", async ({ gameId, api }) => {
  const catalogPath = `/models/${gameId}-catalog.glb`;
  const scene = await openScene({ gameId, carIds: ["car one", "2"], catalogPath, serves: (path) => path === catalogPath });
  try {
    expect(scene.requested).toEqual([`${api}?carId=car%20one`, `${api}?carId=2`, catalogPath]);
    expect(scene.dataset).toMatchObject({ aModelPath: catalogPath, bModelPath: catalogPath, sideAState: "ready", sideBState: "ready", ...wheels });
    expect(scene.errors).toEqual([]);
  } finally { await scene.dispose(); }
});

test("an installed car replaces the catalog car for its own lap only", async () => {
  const installed = "/api/replay/evo-scene/car.glb?carId=installed";
  const scene = await openScene({ gameId: "ac-evo", carIds: ["installed", "missing"], catalogPath: "/models/other.glb", serves: (path) => path === installed || path === "/models/other.glb" });
  try {
    expect(scene.dataset).toMatchObject({ aModelPath: installed, bModelPath: "/models/other.glb", ...wheels });
  } finally { await scene.dispose(); }
});

test("F1 drives the installed car when it is there and the bundled McLaren when it is not", async () => {
  const installed = "/api/replay/f1-scene/car.glb", bundled = "/models/f1_2025_mclaren_mcl39_optimised.glb";
  const missing = await openScene({ gameId: "f1-2025", catalogPath: bundled, serves: (path) => path === bundled });
  try {
    expect(missing.requested[0]).toBe(installed);
    expect(missing.dataset).toMatchObject({ aModelPath: bundled, bModelPath: bundled, ...wheels });
    expect(missing.errors).toEqual([]);
  } finally { await missing.dispose(); }
  const found = await openScene({ gameId: "f1-2025", catalogPath: bundled });
  try {
    expect(found.dataset).toMatchObject({ aModelPath: installed, bModelPath: installed, ...wheels });
  } finally { await found.dispose(); }
});

test("LMU drives the bundled cars and never asks the installation for one", async () => {
  const bundled = "/models/lmu.glb";
  const scene = await openScene({ gameId: "lmu", catalogPath: bundled });
  try {
    expect(scene.requested).toEqual([bundled]);
    expect(scene.dataset).toMatchObject({ aModelPath: bundled, bModelPath: bundled, ...wheels });
  } finally { await scene.dispose(); }
});
