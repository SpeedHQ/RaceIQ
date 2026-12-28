import { expect, test } from "bun:test";
import { beginRequestAuthorization } from "../../../src/runtime/http-access";
import { resourceRoutes } from "../../../src/routes/laps/resource-routes";

const PORT = 3117;

function ask(host: string, init: { method?: string; origin?: string; peer?: string } = {}) {
  const { method = "GET", origin, peer = "127.0.0.1" } = init;
  const request = new Request(`http://${host}:${PORT}/api/replay/game-installs/acc`, {
    method,
    headers: { Host: `${host}:${PORT}`, "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) },
    ...(method === "PUT" ? { body: JSON.stringify({ directory: null }) } : {}),
  });
  beginRequestAuthorization(request, { port: PORT, requestIP: () => ({ address: peer }) } as unknown as Parameters<typeof beginRequestAuthorization>[1]);
  return resourceRoutes.request(request);
}

test("install folders are read and changed only from the local dashboard", async () => {
  expect((await ask("127.0.0.1")).status).toBe(200);
  for (const response of [
    await ask("localhost"),
    await ask("127.0.0.1", { peer: "192.168.1.20" }),
    await ask("localhost", { method: "PUT", origin: `http://localhost:${PORT}` }),
    await ask("127.0.0.1", { method: "PUT" }),
    await ask("127.0.0.1", { method: "PUT", origin: "https://attacker.example" }),
  ]) {
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("directory");
  }
});
