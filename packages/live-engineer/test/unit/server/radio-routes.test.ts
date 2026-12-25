import { expect, test } from "bun:test";
import { createLiveEngineerRadioRoutes } from "../../../server/radio-routes";

function post(app: ReturnType<typeof createLiveEngineerRadioRoutes>, body: unknown) {
  return app.fetch(new Request("http://localhost/api/live-engineer/radio-test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

test("radio test broadcasts the requested volume", async () => {
  const sent: Record<string, unknown>[] = [];
  const app = createLiveEngineerRadioRoutes({ broadcast: (message) => sent.push(message) });
  expect((await post(app, { volume: 0.4 })).status).toBe(200);
  expect(sent).toEqual([{ type: "live-engineer-radio-test", volume: 0.4 }]);
});

test("radio test rejects out-of-range and non-numeric volume without broadcasting", async () => {
  const sent: Record<string, unknown>[] = [];
  const app = createLiveEngineerRadioRoutes({ broadcast: (message) => sent.push(message) });
  for (const body of [{ volume: 1.5 }, { volume: -0.1 }, { volume: "0.5" }, {}]) {
    expect((await post(app, body)).status).toBe(400);
  }
  expect(sent).toEqual([]);
});
