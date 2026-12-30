import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const ACCEPTED_AT = "2026-01-01T00:00:00.000Z";
const DISPLAY_NAME = "Online E2E Driver";
const BOARD = {
  boardId: "e2e1", gameId: "ac-evo", season: "1", carId: "BMW M4 GT3 EVO", carName: "BMW M4 GT3 EVO",
  trackId: "Spa-Francorchamps", trackName: "Spa-Francorchamps", layoutId: "GP",
};
const BEST_MS = 139_438;

interface OnlineE2ESwitches {
  invited: boolean;
  signUpsOpen: boolean;
  uploadsPaused: boolean;
  /** Every request except the test controls loses its connection. */
  offline: boolean;
  cancelSignIn: boolean;
  accountBlocked: boolean;
  /** `POST /v1/accounts/gone` fails. */
  accountCheckFails: boolean;
  userId: string;
  policyVersion: string;
  /** Answers `GET /v1/me` like a server from before names and channels. */
  olderServer: boolean;
  signedInWith: "discord" | "google";
  takenNames: string[];
  nextNameChangeAt: string | null;
  connectable: string[];
  /** What the platform answers instead of a code. */
  channelRefusal: "access_denied" | "no_channel" | "failed" | null;
  /** Sends the driver to this address instead of the stand-in's own page. */
  channelSignInUrl: string | null;
}
export type OnlineE2EControl = Partial<OnlineE2ESwitches> & {
  /** Ends every session the server handed out so far. */
  signedOut?: boolean;
  /** Turns lap sharing off for every driver, as they can on the website. */
  sharingOff?: boolean;
};

type Platform = "youtube" | "twitch" | "kick";
type Channel = { id: string; name: string; url: string };
type Driver = { consent: { termsVersion: string; privacyVersion: string; acceptedAt: string } | null; sharing: boolean; chosenName: string | null; channels: Record<Platform, Channel | null> };
type Upload = { id: string; userId: string; status: "reserved" | "waiting"; sha256: string; stored: boolean };
type UploadRequest = { idempotencyKey: string; lapTimeMs: number; bytes: number; sha256: string };

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
async function readJson<T>(request: IncomingMessage): Promise<T> {
  return JSON.parse((await readBody(request)).toString("utf8")) as T;
}
function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

/** A small leaderboard server for one test run. It keeps the rules RaceIQ relies on, not the real server's storage. */
export async function startOnlineE2EPlatform() {
  const switches: OnlineE2ESwitches = {
    invited: true, signUpsOpen: true, uploadsPaused: false, offline: false, cancelSignIn: false, accountBlocked: false, accountCheckFails: false,
    userId: "e2e-online-user", policyVersion: "2026-01",
    olderServer: false, signedInWith: "discord", takenNames: [], nextNameChangeAt: null, connectable: ["youtube", "twitch", "kick"], channelRefusal: null, channelSignInUrl: null,
  };
  const requests: Record<string, number> = {};
  const drivers = new Map<string, Driver>();
  const sessions = new Map<string, string>();
  const codes = new Map<string, { challenge: string; userId: string }>();
  const channelCodes = new Map<string, { userId: string; platform: Platform }>();
  const uploads = new Map<string, Upload>();
  let origin = "";

  const control = ({ signedOut, sharingOff, ...patch }: OnlineE2EControl) => {
    Object.assign(switches, patch);
    if (sharingOff) for (const driver of drivers.values()) driver.sharing = false;
    if (signedOut) sessions.clear();
  };
  const currentConsent = () => ({ termsVersion: switches.policyVersion, privacyVersion: switches.policyVersion, acceptedAt: ACCEPTED_AT });
  const driverOf = (userId: string) => {
    const driver = drivers.get(userId) ?? { consent: null, sharing: false, chosenName: null, channels: { youtube: null, twitch: null, kick: null } };
    drivers.set(userId, driver);
    return driver;
  };
  const profile = (userId: string) => {
    const { consent, sharing, chosenName, channels } = driverOf(userId);
    const older = { userId, displayName: chosenName ?? DISPLAY_NAME, avatarUrl: null, invited: switches.invited, consent, sharing };
    return switches.olderServer ? older : {
      ...older, email: "e2e@example.com", signedInWith: switches.signedInWith, nameChosen: chosenName !== null, nextNameChangeAt: switches.nextNameChangeAt, channels, connectable: switches.connectable,
    };
  };
  const uploadAnswer = ({ id, status }: Upload) => ({ id, status, reason: null, rank: null });
  const ticket = (upload: Upload) => ({
    id: upload.id, status: "reserved", uploadUrl: `${origin}/storage/${upload.id}`,
    headers: { "Content-Type": "application/octet-stream" }, expiresAt: new Date(Date.now() + 600_000).toISOString(),
  });

  const startSignIn = (url: URL, response: ServerResponse) => {
    const redirect = URL.parse(url.searchParams.get("redirectUri") ?? "");
    const challenge = url.searchParams.get("codeChallenge") ?? "";
    const state = url.searchParams.get("state");
    if (!redirect || redirect.protocol !== "http:" || redirect.hostname !== "127.0.0.1" || !redirect.port || challenge.length !== 43 || !state) {
      return json(response, 400, { error: "invalid_request" });
    }
    redirect.searchParams.set("state", state);
    const refusal = switches.cancelSignIn ? "access_denied" : !switches.signUpsOpen && !drivers.has(switches.userId) ? "sign_ups_closed" : null;
    if (refusal) redirect.searchParams.set("error", refusal);
    else {
      const code = randomUUID();
      codes.set(code, { challenge, userId: switches.userId });
      redirect.searchParams.set("code", code);
    }
    response.writeHead(302, { Location: redirect.href, "Cache-Control": "no-store" });
    response.end();
  };
  const exchangeCode = async (request: IncomingMessage, response: ServerResponse) => {
    const { code, codeVerifier } = await readJson<{ code: string; codeVerifier: string }>(request);
    const grant = codes.get(code);
    codes.delete(code);
    if (!grant || createHash("sha256").update(codeVerifier).digest("base64url") !== grant.challenge) return json(response, 400, { error: "invalid_code" });
    const token = randomUUID();
    sessions.set(token, grant.userId);
    driverOf(grant.userId).consent = currentConsent();
    json(response, 200, { token });
  };
  const setSharing = async (userId: string, request: IncomingMessage, response: ServerResponse) => {
    const { sharing, termsVersion, privacyVersion } = await readJson<{ sharing: boolean; termsVersion: string; privacyVersion: string }>(request);
    const driver = driverOf(userId);
    if (termsVersion !== switches.policyVersion || privacyVersion !== switches.policyVersion) return json(response, 403, { error: "consent_required" });
    driver.consent = currentConsent();
    driver.sharing = sharing;
    json(response, 200, profile(userId));
  };
  const setName = async (userId: string, request: IncomingMessage, response: ServerResponse) => {
    const { displayName } = await readJson<{ displayName: string | null }>(request);
    if (displayName !== null && (displayName.length < 2 || displayName.length > 32)) return json(response, 400, { error: "invalid_request" });
    if (displayName?.includes("://")) return json(response, 400, { error: "name_not_allowed" });
    if (switches.nextNameChangeAt) return json(response, 409, { error: "name_changed_recently" });
    if (displayName && switches.takenNames.includes(displayName)) return json(response, 409, { error: "name_taken" });
    driverOf(userId).chosenName = displayName;
    json(response, 200, profile(userId));
  };
  const startChannel = async (userId: string, request: IncomingMessage, response: ServerResponse) => {
    const { platform, redirectUri, state } = await readJson<{ platform: Platform; redirectUri: string; state: string }>(request);
    const redirect = URL.parse(redirectUri);
    if (redirect?.protocol !== "http:" || redirect.hostname !== "127.0.0.1" || !redirect.port || !state || !switches.connectable.includes(platform)) {
      return json(response, 400, { error: "invalid_request" });
    }
    const page = new URL("/channel-sign-in", origin);
    page.search = new URLSearchParams({ userId, platform, redirectUri, state }).toString();
    json(response, 200, { authorizationUrl: switches.channelSignInUrl ?? page.href });
  };
  const answerChannel = (url: URL, response: ServerResponse) => {
    const redirect = new URL(url.searchParams.get("redirectUri")!);
    redirect.searchParams.set("state", url.searchParams.get("state")!);
    if (switches.channelRefusal) redirect.searchParams.set("error", switches.channelRefusal);
    else {
      const code = randomUUID();
      channelCodes.set(code, { userId: url.searchParams.get("userId")!, platform: url.searchParams.get("platform") as Platform });
      redirect.searchParams.set("code", code);
    }
    response.writeHead(302, { Location: redirect.href, "Cache-Control": "no-store" }).end();
  };
  const completeChannel = async (userId: string, request: IncomingMessage, response: ServerResponse) => {
    const { code } = await readJson<{ code: string }>(request);
    const grant = channelCodes.get(code);
    channelCodes.delete(code);
    if (grant?.userId !== userId) return json(response, 400, { error: "invalid_code" });
    const { channels } = driverOf(userId);
    channels[grant.platform] = { id: `e2e-${grant.platform}`, name: `E2E ${grant.platform} channel`, url: `https://channels.example/${grant.platform}` };
    json(response, 200, { channels });
  };
  const requestUpload = async (userId: string, request: IncomingMessage, response: ServerResponse) => {
    const lap = await readJson<UploadRequest>(request);
    const driver = driverOf(userId);
    const known = uploads.get(lap.idempotencyKey);
    if (known) return json(response, 200, known.status === "reserved" ? ticket(known) : uploadAnswer(known));
    if (switches.uploadsPaused) return json(response, 503, { error: "uploads_paused" });
    if (!switches.invited) return json(response, 403, { error: "not_invited" });
    if (driver.consent?.termsVersion !== switches.policyVersion) return json(response, 403, { error: "consent_required" });
    if (!driver.sharing) return json(response, 403, { error: "sharing_off" });
    if (lap.lapTimeMs >= BEST_MS * 2) return json(response, 200, { status: "not_ranked", timeToBeatMs: BEST_MS });
    const upload: Upload = { id: randomUUID(), userId, status: "reserved", sha256: lap.sha256, stored: false };
    uploads.set(lap.idempotencyKey, upload);
    json(response, 200, ticket(upload));
  };
  const storeFile = async (id: string, request: IncomingMessage, response: ServerResponse) => {
    const upload = [...uploads.values()].find((entry) => entry.id === id);
    if (!upload || request.headers.authorization || createHash("sha256").update(await readBody(request)).digest("hex") !== upload.sha256) {
      return json(response, 403, { error: "refused" });
    }
    upload.stored = true;
    response.writeHead(200).end();
  };

  const route = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", origin);
    const name = `${request.method} ${url.pathname}`;
    if (name === "POST /__test__/control") {
      control(await readJson<OnlineE2EControl>(request));
      return json(response, 200, switches);
    }
    if (name === "GET /__test__/stats") return json(response, 200, requests);
    if (switches.offline) return void request.socket.destroy();
    requests[name] = (requests[name] ?? 0) + 1;

    const boardFile = { ...BOARD, generatedAt: ACCEPTED_AT };
    if (name === "GET /v1/index.json") return json(response, 200, { generatedAt: ACCEPTED_AT, boards: [{ ...BOARD, entries: 1, bestMs: BEST_MS }] });
    if (name === `GET /v1/boards/${BOARD.boardId}.json`) return json(response, 200, { ...boardFile, rows: [{
      rank: 1, lapId: "e2e-lap", driver: { userId: switches.userId, displayName: DISPLAY_NAME, avatarUrl: null }, lapTimeMs: BEST_MS,
      sectorTimesMs: null, gameVersion: "0.4.1", assists: null, acceptedAt: ACCEPTED_AT, hasRecording: true,
    }] });
    if (name === "GET /v1/policy") return json(response, 200, {
      termsVersion: switches.policyVersion, privacyVersion: switches.policyVersion,
      termsUrl: "https://raceiq.example/terms", privacyUrl: "https://raceiq.example/privacy",
    });
    if (name === "GET /channel-sign-in") return answerChannel(url, response);
    if (name === "GET /sign-in") return startSignIn(url, response);
    if (name === "POST /v1/auth/token") return exchangeCode(request, response);
    if (name === "POST /v1/accounts/gone") {
      if (switches.accountCheckFails) return json(response, 500, { error: "internal_error" });
      const { userIds } = await readJson<{ userIds: string[] }>(request);
      return json(response, 200, { gone: userIds.filter((id) => !drivers.has(id)) });
    }
    const stored = /^PUT \/storage\/([^/]+)$/.exec(name)?.[1];
    if (stored) return storeFile(stored, request, response);

    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
    const userId = sessions.get(token);
    if (!userId) return json(response, 401, { error: "sign_in_required" });
    if (name === "POST /v1/auth/sign-out") {
      sessions.delete(token);
      return void response.writeHead(204).end();
    }
    if (name === "DELETE /v1/me") {
      drivers.delete(userId);
      for (const [key, owner] of sessions) if (owner === userId) sessions.delete(key);
      return json(response, 202, { status: "deleting" });
    }
    if (name === "GET /v1/me/export") return json(response, 200, { ...profile(userId), laps: [] });
    if (switches.accountBlocked) return json(response, 403, { error: "account_blocked" });
    if (name === "GET /v1/me") return json(response, 200, profile(userId));
    if (name === "PUT /v1/me/sharing") return setSharing(userId, request, response);
    if (name === "PUT /v1/me/name") return setName(userId, request, response);
    if (name === "POST /v1/me/channels/connect") return startChannel(userId, request, response);
    if (name === "POST /v1/me/channels/complete") return completeChannel(userId, request, response);
    const removed = /^DELETE \/v1\/me\/channels\/(youtube|twitch|kick)$/.exec(name)?.[1] as Platform | undefined;
    if (removed) {
      const { channels } = driverOf(userId);
      channels[removed] = null;
      return json(response, 200, { channels });
    }
    if (name === "POST /v1/uploads") return requestUpload(userId, request, response);
    if (/^DELETE \/v1\/laps\/[^/]+$/.test(name)) return void response.writeHead(204).end();
    const [, uploadId, complete] = /^(?:GET|POST) \/v1\/uploads\/([^/]+)(\/complete)?$/.exec(name) ?? [];
    const upload = [...uploads.values()].find((entry) => entry.id === uploadId && entry.userId === userId);
    if (!upload) return json(response, 404, { error: "not_found" });
    if (complete) {
      if (!upload.stored) return json(response, 409, { error: "file_missing" });
      upload.status = "waiting";
    }
    json(response, 200, uploadAnswer(upload));
  };

  const server = createServer((request, response) => {
    route(request, response).catch(() => { if (response.headersSent) response.end(); else json(response, 400, { error: "invalid_request" }); });
  });
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Online E2E platform did not bind a TCP port");
  origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    env: { RACEIQ_E2E_ONLINE_ORIGIN: origin, RACEIQ_BOARDS_URL: origin },
    requests,
    control,
    async close() {
      const closed = Promise.withResolvers<void>();
      server.close((error) => error ? closed.reject(error) : closed.resolve());
      server.closeAllConnections();
      await closed.promise;
    },
  };
}
