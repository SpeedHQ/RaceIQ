import { expect, test } from "bun:test";
import { shouldForwardLocalAiProof, type LocalProxyProofRequest } from "../../dev-proxy-proof";

const portlessUrl = new URL("http://raceiq-worktree.localhost:1355");
const request: LocalProxyProofRequest = {
  transport: "websocket", platform: "darwin", path: "/api/voice-chat/listen",
  host: portlessUrl.host, origin: portlessUrl.origin, localPort: 4051,
  remoteAddress: "127.0.0.1", remotePort: 54321, portlessUrl, relayedDashboardPorts: new Set(),
};
const allowed = (patch: Partial<LocalProxyProofRequest> = {}) => shouldForwardLocalAiProof({ ...request, ...patch });

test("only the trusted local same-origin voice websocket receives a development subscription proof", () => {
  expect(allowed()).toBe(true);
  expect(allowed({ path: "/api/voice-chat/listen?client=radio" })).toBe(true);
  expect(allowed({ path: "/ws" })).toBe(false);
  expect(allowed({ path: "/api/voice-chat/listen/extra" })).toBe(false);
  expect(allowed({ origin: undefined })).toBe(false);
  expect(allowed({ origin: "https://attacker.example" })).toBe(false);
  expect(allowed({ host: "192.168.1.12:4051" })).toBe(false);
  expect(allowed({ host: "127.0.0.1:4051", origin: "http://127.0.0.1:4051" })).toBe(false);
  expect(allowed({ remoteAddress: "192.168.1.12" })).toBe(false);
  expect(allowed({ remotePort: undefined })).toBe(false);
  expect(allowed({ relayedDashboardPorts: new Set([54321]) })).toBe(false);
  expect(allowed({ platform: "win32" })).toBe(false);
  expect(allowed({ portlessUrl: null })).toBe(false);
});

test("retains the prior HTTP proof policy for desktop AI and local game scenes", () => {
  expect(allowed({ transport: "http", path: "/api/race-engineer/ask" })).toBe(true);
  expect(allowed({ transport: "http", path: "/api/race-engineer/ask", platform: "linux" })).toBe(false);
  expect(allowed({ transport: "http", path: "/api/replay/game-installs/f1-2025", platform: "win32", host: "127.0.0.1:4051" })).toBe(true);
  expect(allowed({ transport: "http", path: "/api/replay/lmu-scene/example", platform: "win32", host: "127.0.0.1:4051" })).toBe(true);
  expect(allowed({ transport: "http", path: "/api/replay/game-installs/f1-2025", platform: "win32", relayedDashboardPorts: new Set([54321]) })).toBe(false);
});
