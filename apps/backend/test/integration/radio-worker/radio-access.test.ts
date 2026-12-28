import { afterAll, beforeAll, expect, test } from "bun:test";
import { RADIO_AUDIO_DIRECT_PATH, RADIO_AUDIO_MAIN_PATH } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { beginRequestAuthorization, createHttpAccess } from "../../../src/runtime/http-access";
import { startRadioHarness, type RadioHarness } from "../../support/radio-worker/radio-harness";

const PASSWORD = "radio-password";
const SIGNED_IN = { authorization: `Basic ${btoa(`raceiq:${PASSWORD}`)}` };
let radio: RadioHarness;

beforeAll(async () => { radio = await startRadioHarness({ env: { SERVER_PASSWORD: PASSWORD } }); });
afterAll(async () => { await radio.stop(); });

async function upgradeStatus(port: number, path: string, headers: Record<string, string>): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers },
  });
  return response.status;
}

test("both audio sockets apply the same access rules", async () => {
  const directPort = await radio.directPort();
  for (const [port, path] of [[radio.mainPort, RADIO_AUDIO_MAIN_PATH], [directPort, RADIO_AUDIO_DIRECT_PATH]] as const) {
    const ownOrigin = `http://127.0.0.1:${radio.mainPort}`;
    expect(await upgradeStatus(port, `${path}?client=browser`, { origin: "https://evil.example", ...SIGNED_IN })).toBe(403);
    expect(await upgradeStatus(port, `${path}?client=browser`, { "sec-fetch-site": "cross-site", ...SIGNED_IN })).toBe(403);
    expect(await upgradeStatus(port, `${path}?client=browser`, { host: "evil.example" })).not.toBe(101);
    expect(await upgradeStatus(port, `${path}?client=browser`, { origin: ownOrigin })).toBe(401);
    expect(await upgradeStatus(port, `${path}?client=phone`, { origin: ownOrigin, ...SIGNED_IN })).toBe(400);
    expect(await upgradeStatus(port, path, {})).toBe(400);
  }
});

test("only a native client on this PC may skip the sign-in, and only for audio", async () => {
  const native = await radio.connectDirect("desktop");
  await native.close();
  const relayed = await radio.connectMain("desktop");
  await relayed.close();

  const access = await createHttpAccess({ NODE_ENV: "production", SERVER_PASSWORD: PASSWORD });
  const statusOf = async (url: string, peer: string, headers: Record<string, string> = {}) => {
    const request = new Request(url, { headers: { host: new URL(url).host, ...headers } });
    beginRequestAuthorization(request, { port: 3117, requestIP: () => ({ address: peer, family: "IPv4", port: 50_000 }) });
    return (await access.authorize(request))?.status ?? null;
  };
  const audio = (host: string) => `http://${host}:3117${RADIO_AUDIO_MAIN_PATH}?client=desktop`;
  expect(await statusOf(audio("127.0.0.1"), "127.0.0.1")).toBeNull();
  expect(await statusOf(audio("127.0.0.1"), "127.0.0.1", { "x-forwarded-for": "203.0.113.9" })).toBe(401);
  expect(await statusOf(audio("192.168.1.10"), "192.168.1.5")).toBe(401);
  expect(await statusOf(audio("192.168.1.10"), "192.168.1.5", SIGNED_IN)).toBeNull();
  expect(await statusOf("http://127.0.0.1:3117/api/settings", "127.0.0.1")).toBe(401);
});
