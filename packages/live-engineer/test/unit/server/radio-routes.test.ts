import { expect, test } from "bun:test";
import { createLiveEngineerRadioRenderRoutes } from "../../../server/dev-routes";
import { createLiveEngineerRadioRoutes } from "../../../server/radio-routes";

function harness() {
  const played: [string, number][] = [];
  const app = createLiveEngineerRadioRoutes({
    playRadioCheck: (volume) => played.push(["radio-check", volume]),
    playBeep: (volume) => played.push(["beep", volume]),
  });
  return { app, played };
}

const post = (app: { fetch(request: Request): Response | Promise<Response> }, path: string, body: unknown) => app.fetch(new Request(`http://localhost${path}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
}));

test("radio test and beep preview play at the requested volume", async () => {
  const { app, played } = harness();
  expect((await post(app, "/api/live-engineer/radio-test", { volume: 0.4 })).status).toBe(200);
  expect(await (await post(app, "/api/live-engineer/beep-preview", { volume: 0.7 })).json()).toEqual({ ok: true });
  expect(played).toEqual([["radio-check", 0.4], ["beep", 0.7]]);
});

test("radio test and beep preview reject a missing, non-numeric or out-of-range volume", async () => {
  const { app, played } = harness();
  for (const path of ["/api/live-engineer/radio-test", "/api/live-engineer/beep-preview"]) {
    for (const body of [{ volume: 1.5 }, { volume: -0.1 }, { volume: "0.5" }, {}]) {
      expect((await post(app, path, body)).status).toBe(400);
    }
  }
  expect(played).toEqual([]);
});

test("the radio render route is for development and reports missing speech", async () => {
  const path = "/api/dev/live-engineer/radio-render";
  const app = createLiveEngineerRadioRenderRoutes({ synthesize: async () => ({ ok: false, error: "unavailable", reason: "executable-missing" }) });
  expect((await post(app, path, { text: "Box now.", radioStatic: true })).status).toBe(503);
  expect((await post(app, path, { text: "", radioStatic: true })).status).toBe(400);
  const environment = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    expect((await post(app, path, { text: "Box now.", radioStatic: true })).status).toBe(404);
  } finally {
    process.env.NODE_ENV = environment;
  }
});
