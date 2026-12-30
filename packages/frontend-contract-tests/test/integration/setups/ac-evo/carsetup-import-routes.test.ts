import { ROOT_DIR } from "@raceiq/runtime-config/paths";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";
import { createSetupsRoutes } from "@raceiq/setups/server";
import { getSetupsBaseDir, resolveGuardedSetupFile } from "@raceiq/backend/setups/file-guard";

function unused(): never { throw new Error("service not used by tune routes"); }
const tuneCrudRoutes = createSetupsRoutes({ getSetupsBaseDir, resolveGuardedSetupFile, captureF1SetupFromLaps: unused, loadArmComparison: unused, selectCleanLaps: unused, resolveLapCorners: unused });
import { getAllAcEvoCars } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { deleteTune, getTuneById } from "@raceiq/db/tune-queries";
import { parseCarSetup } from "@raceiq/game-ac-evo/carsetup-wire";
import { summarizeCarSetup } from "@raceiq/game-ac-evo/carsetup";
/**
 * End-to-end route tests for importing a binary AC EVO `.carsetup`, driven
 * through the real Hono app with the driver's own files.
 *
 * These exist because the unit tests around `carSlugFromPresetId` and the
 * base64 round-trip all passed while the actual import still failed with
 * "unexpected token ... invalid JSON" — the bug was in the request/response
 * plumbing, which only a real request exercises.
 *
 * Fixtures are the two files that reproduced it: `mustang.carsetup` (carries a
 * preset id) and `Tourist.carsetup` (decodes fine but has NO preset id, so no
 * car can be read from it).
 */

const FIXTURES = resolve(ROOT_DIR, "packages/test-fixtures/artifacts/carsetup");
const read = (name: string) => readFileSync(resolve(FIXTURES, name));

async function inspect(bytes: Buffer) {
  return await tuneCrudRoutes.request("/api/tunes/inspect-carsetup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contentBase64: bytes.toString("base64") }),
  });
}

describe("POST /api/tunes/inspect-carsetup", () => {
  test("mustang.carsetup — reads the car out of the preset id", async () => {
    const res = await inspect(read("mustang.carsetup"));
    expect(res.status).toBe(200);
    // Parse as text first: an HTML error page here is exactly the
    // "unexpected token" the driver saw, and res.json() would obscure it.
    const body = await res.text();
    expect(body.startsWith("{"), `expected JSON, got: ${body.slice(0, 120)}`).toBe(true);

    const json = JSON.parse(body);
    expect(json.carModel).toBe("ford_mustang_gt3");
    expect(json.carName).toBe("Ford Mustang GT3");
    expect(json.knownCar).toBe(true);
    expect(json.knobs).toBeDefined();
    expect(Array.isArray(json.sections)).toBe(true);
  });
  test("inspect exposes source corner rows and knob metadata", async () => {
    const bytes = read("Default-12312.carsetup");
    const res = await inspect(bytes);
    expect(res.status).toBe(200);
    const json = await res.json() as { sections: Array<{ title: string; rows: Array<{ label: string; value: string; num?: number; knob?: string }> }> };
    const frontLeft = json.sections.find((section) => section.title === "Front left")!;
    const frontRight = json.sections.find((section) => section.title === "Front right")!;
    expect(frontLeft.rows.find((row) => row.label === "Wheel rate")?.num).toBe(240);
    expect(frontLeft.rows.find((row) => row.label === "Wheel rate")?.knob).toBe("frontSpringRate");
    expect(Number.parseFloat(frontRight.rows.find((row) => row.label === "Wheel rate")!.value)).toBe(220);
    expect(frontRight.rows.find((row) => row.label === "Wheel rate")?.knob).toBeUndefined();
  });


  test("Tourist.carsetup — decodes, but states no car", async () => {
    const res = await inspect(read("Tourist.carsetup"));
    // Must be a clean 200 with nulls, NOT an error: the file is perfectly
    // valid, it just doesn't identify its car. Failing here would push the
    // driver into an error state for a file they can legitimately import.
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body.startsWith("{"), `expected JSON, got: ${body.slice(0, 120)}`).toBe(true);

    const json = JSON.parse(body);
    expect(json.presetId).toBeNull();
    expect(json.carModel).toBeNull();
    expect(json.knownCar).toBe(false);
  });

  test("a non-setup body is rejected as JSON, not as an HTML error page", async () => {
    const res = await inspect(Buffer.from("definitely not a carsetup", "utf-8"));
    expect(res.status).toBe(400);
    const body = await res.text();
    expect(body.startsWith("{"), `expected JSON, got: ${body.slice(0, 120)}`).toBe(true);
    expect(JSON.parse(body).error).toBeTruthy();
  });
});

describe("POST /api/tunes/import-file — AC Evo binary uploads", () => {
  const audi = getAllAcEvoCars().find((car) => car.model === "audi_r8_lms_gt3_evo_2")!;

  test("imports real setup values into the catalog without a game installation", async () => {
    const res = await tuneCrudRoutes.request("/api/tunes/import-file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gameId: "ac-evo", fileName: "Default-12312.carsetup",
        carId: audi.name,
        contentBase64: read("Default-12312.carsetup").toString("base64"),
      }),
    });
    expect(res.status).toBe(201);
    const body = await res.json() as { id: number };
    try {
      const tune = await getTuneById(body.id);
      expect(tune?.gameId).toBe("ac-evo");
      expect(tune?.carId).toBe(audi.name);
      const settings = JSON.parse(tune!.settings);
      const source = read("Default-12312.carsetup");
      expect(settings.carSetupBase64).toBe(source.toString("base64"));
      const saved = parseCarSetup(Buffer.from(settings.carSetupBase64, "base64"));
      expect(summarizeCarSetup(saved!).find((section) => section.title === "Front right")!
        .rows.find((row) => row.label === "Wheel rate")?.value).toBe("220 kN/m");
      expect(settings.frontLeftTyrePressure).toBeCloseTo(35, 3);
    } finally {
      await deleteTune(body.id);
    }
  });

  test("accepts a BMW M4 GT3 Evo setup, whose file names the car bmw_m4_gt3", async () => {
    // Same-length preset id, so the protobuf framing stays valid.
    const bmw = Buffer.from(read("Default-12312.carsetup").toString("latin1").replace("ks_audi_r8_lms_gt3_evo_2", "ks_bmw_m4_gt3_preset_abc"), "latin1");
    expect((await (await inspect(bmw)).json() as { carName: string }).carName).toBe("BMW M4 GT3 Evo");

    const importAs = (carId: string) => tuneCrudRoutes.request("/api/tunes/import-file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gameId: "ac-evo", fileName: "Default test.carsetup", carId, contentBase64: bmw.toString("base64") }),
    });
    const accepted = await importAs("BMW M4 GT3 Evo");
    expect(accepted.status).toBe(201);
    const { id } = await accepted.json() as { id: number };
    try {
      expect((await getTuneById(id))?.carId).toBe("BMW M4 GT3 Evo");
    } finally {
      await deleteTune(id);
    }
    const rejected = await importAs(audi.name);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({ error: "This setup belongs to BMW M4 GT3 Evo" });
  });

  test("rejects a setup assigned to another car and non-setup bytes", async () => {
    for (const overrides of [
      { carId: "" },
      { contentBase64: Buffer.from("not a setup").toString("base64") },
      { fileName: "setup.json" },
    ]) {
      const res = await tuneCrudRoutes.request("/api/tunes/import-file", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          gameId: "ac-evo", fileName: "Default-12312.carsetup", carId: audi.name,
          contentBase64: read("Default-12312.carsetup").toString("base64"),
          ...overrides,
        }),
      });
      expect(res.status).toBe(400);
    }
  });
});

describe("POST /api/tunes/place-setup — payload validation", () => {
  /** The schema demands exactly one of content / contentBase64. */
  async function place(body: unknown) {
    return await tuneCrudRoutes.request("/api/tunes/place-setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  test("rejects a .carsetup sent as JSON content", async () => {
    const res = await place({
      gameId: "ac-evo",
      carName: "ford_mustang_gt3",
      trackName: "spa",
      fileName: "mustang.carsetup",
      content: { not: "a real setup" },
    });
    // 400 either way; the point is a structured JSON error rather than a crash.
    expect(res.status).toBeGreaterThanOrEqual(400);
    const body = await res.text();
    expect(body.startsWith("{"), `expected JSON, got: ${body.slice(0, 120)}`).toBe(true);
  });

  test("rejects both content and contentBase64 at once", async () => {
    const res = await place({
      gameId: "ac-evo",
      carName: "ford_mustang_gt3",
      trackName: "spa",
      fileName: "mustang.carsetup",
      content: { a: 1 },
      contentBase64: read("mustang.carsetup").toString("base64"),
    });
    expect(res.status).toBe(400);
  });

  test("rejects neither", async () => {
    const res = await place({
      gameId: "ac-evo",
      carName: "ford_mustang_gt3",
      trackName: "spa",
      fileName: "mustang.carsetup",
    });
    expect(res.status).toBe(400);
  });
});

/**
 * The client-side half of the "unexpected token ... is not valid JSON" bug.
 *
 * The server answers an unknown /api path with `404 Not Found` as text/plain.
 * The hooks used to call `res.json()` on any non-ok response, so a route the
 * running server didn't have yet surfaced as a JSON parse error pointing at
 * nothing — instead of "that endpoint isn't there". `errorFromResponse` reads
 * the body as text first and only parses when it actually looks like JSON.
 */
describe("errorFromResponse", () => {
  test("a plain-text 404 does not throw a parse error", async () => {
    const res = new Response("404 Not Found", { status: 404, statusText: "Not Found" });
    const err = await errorFromResponse(res);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("404");
    // The actionable part: says the endpoint is missing, not "unexpected token".
    expect(err.message.toLowerCase()).toContain("endpoint missing");
    expect(err.message.toLowerCase()).not.toContain("unexpected token");
  });

  test("a JSON error body still yields the server's own message", async () => {
    const res = new Response(JSON.stringify({ error: "Couldn't decode that .carsetup file" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
    expect((await errorFromResponse(res)).message).toBe("Couldn't decode that .carsetup file");
  });

  test("preserves contracted status and code", async () => {
    const err = await errorFromResponse(new Response(JSON.stringify({
      code: "RECORDING_PROCESSING",
      error: "Recording is queued or processing",
    }), { status: 409 }));
    expect(err.message).toBe("Recording is queued or processing");
    expect(err.status).toBe(409);
    expect(err.code).toBe("RECORDING_PROCESSING");
  });


  test("an HTML error page degrades to status + snippet, never a parse throw", async () => {
    const res = new Response("<!DOCTYPE html><html><body>nope</body></html>", { status: 500, statusText: "Internal Server Error" });
    const err = await errorFromResponse(res);
    expect(err.message).toContain("500");
    expect(err.message.toLowerCase()).not.toContain("unexpected token");
  });

  test("an empty body yields status text alone", async () => {
    const err = await errorFromResponse(new Response("", { status: 502, statusText: "Bad Gateway" }));
    expect(err.message).toBe("502 Bad Gateway");
  });
});
