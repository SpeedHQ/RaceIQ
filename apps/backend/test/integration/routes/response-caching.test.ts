import { afterEach, beforeEach, expect, spyOn, test, type Mock } from "bun:test";
import app from "../../../src/routes/index";
import { getHttpAccess } from "../../../src/runtime/http-access";

const ASSET = "/api/ac-evo-assets/free-roam/eifel.map.svg";
const httpAccess = getHttpAccess();
const usesSessions = httpAccess.usesSessions;
let authorize: Mock<typeof httpAccess.authorize>;

beforeEach(() => {
  httpAccess.usesSessions = true;
  authorize = spyOn(httpAccess, "authorize").mockResolvedValue(undefined);
});

afterEach(() => {
  authorize.mockRestore();
  httpAccess.usesSessions = usesSessions;
});

test("JSON and error responses behind login are not stored", async () => {
  const laps = await app.request("/api/laps");
  expect(laps.status).toBe(200);
  expect(laps.headers.get("Cache-Control")).toBe("no-store");
  const missing = await app.request("/api/ac-evo-assets/free-roam/unknown.map.svg");
  expect(missing.status).toBe(404);
  expect(missing.headers.get("Cache-Control")).toBe("no-store");
});

test("an unversioned asset behind login keeps its short private lifetime", async () => {
  const response = await app.request(ASSET);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, max-age=3600");
});

test("a denied asset request never carries the asset lifetime", async () => {
  authorize.mockResolvedValue(Response.json({ error: "login_required" }, { status: 401, headers: { "Cache-Control": "no-store" } }));
  const response = await app.request(ASSET);
  expect(response.status).toBe(401);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
});
