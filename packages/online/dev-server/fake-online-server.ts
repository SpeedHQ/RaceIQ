import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const ACCEPTED_AT = "2026-01-01T00:00:00.000Z";
const DISPLAY_NAME = "Online E2E Driver";
const BOARD = {
  boardId: "e2e1", gameId: "ac-evo", season: 1, carId: "BMW M4 GT3 EVO", carName: "BMW M4 GT3 EVO",
  trackId: "Spa-Francorchamps", trackName: "Spa-Francorchamps", layoutId: "GP",
};
const BEST_MS = 139_438;

interface FakeOnlineSwitches {
  invited: boolean;
  signUpsOpen: boolean;
  uploadsPaused: boolean;
  /** Every request except the test controls loses its connection. */
  offline: boolean;
  cancelSignIn: boolean;
  /** Why the sign-in page sends the driver back without a code. */
  signInRefusal: "banned" | "too_many_requests" | null;
  accountBlocked: boolean;
  /** `POST /v1/accounts/gone` fails. */
  accountCheckFails: boolean;
  userId: string;
  policyVersion: string;
  /** Answers `GET /v1/me` like a server from before names. */
  olderServer: boolean;
  signedInWith: "discord" | "google";
  takenNames: string[];
  nextNameChangeAt: string | null;
}
export type FakeOnlineControl = Partial<FakeOnlineSwitches> & {
  /** Ends every session the server handed out so far. */
  signedOut?: boolean;
  /** Turns lap sharing off for every driver, as they can on the website. */
  sharingOff?: boolean;
};

type Driver = { consent: { termsVersion: string; privacyVersion: string; acceptedAt: string } | null; sharing: boolean; shareSetups: boolean; chosenName: string | null };
type Upload = { id: string; userId: string; status: "reserved" | "waiting"; sha256: string; bytes: number; stored: boolean };
type UploadRequest = { idempotencyKey: string; lapTimeMs: number; bytes: number; sha256: string; setup?: { content: string; sha256: string }; appVersion: string };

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

/** A small Online server for development and tests. It keeps the rules RaceIQ relies on, in memory only. */
export async function startFakeOnlineServer() {
  const switches: FakeOnlineSwitches = {
    invited: true, signUpsOpen: true, uploadsPaused: false, offline: false, cancelSignIn: false, signInRefusal: null, accountBlocked: false, accountCheckFails: false,
    userId: "e2e-online-user", policyVersion: "2026-01",
    olderServer: false, signedInWith: "discord", takenNames: [], nextNameChangeAt: null,
  };
  const requests: Record<string, number> = {};
  const drivers = new Map<string, Driver>();
  const sessions = new Map<string, string>();
  const codes = new Map<string, { challenge: string; userId: string }>();
  const uploads = new Map<string, Upload>();
  const uploadRequests: UploadRequest[] = [];
  let origin = "";

  const control = ({ signedOut, sharingOff, ...patch }: FakeOnlineControl) => {
    Object.assign(switches, patch);
    if (sharingOff) for (const driver of drivers.values()) driver.sharing = false;
    if (signedOut) sessions.clear();
  };
  const currentConsent = () => ({ termsVersion: switches.policyVersion, privacyVersion: switches.policyVersion, acceptedAt: ACCEPTED_AT });
  const driverOf = (userId: string) => {
    const driver = drivers.get(userId) ?? { consent: null, sharing: false, shareSetups: false, chosenName: null };
    drivers.set(userId, driver);
    return driver;
  };
  const profile = (userId: string) => {
    const { consent, sharing, shareSetups, chosenName } = driverOf(userId);
    const older = { userId, displayName: chosenName ?? DISPLAY_NAME, avatarUrl: null, invited: switches.invited, consent, sharing };
    return switches.olderServer ? older : {
      ...older, shareSetups, email: "e2e@example.com", signedInWith: switches.signedInWith, nameChosen: chosenName !== null, nextNameChangeAt: switches.nextNameChangeAt,
      // The real server also sends these for the website; RaceIQ ignores them.
      channels: { youtube: null, twitch: { id: "1", name: "E2E Twitch channel", url: "https://www.twitch.tv/e2e" }, kick: null }, connectable: ["youtube", "twitch", "kick"],
    };
  };
  const uploadAnswer = ({ id, status }: Upload) => ({ id, status, reason: null, rank: null });
  const ticket = (upload: Upload) => ({
    id: upload.id, status: "reserved", uploadUrl: `${origin}/storage/${upload.id}`,
    headers: { "Content-Length": String(upload.bytes) }, expiresAt: new Date(Date.now() + 600_000).toISOString(),
  });

  const startSignIn = (url: URL, response: ServerResponse) => {
    const redirect = URL.parse(url.searchParams.get("redirectUri") ?? "");
    const challenge = url.searchParams.get("codeChallenge") ?? "";
    const state = url.searchParams.get("state");
    if (!redirect || redirect.protocol !== "http:" || redirect.hostname !== "127.0.0.1" || !redirect.port || challenge.length !== 43 || !state) {
      return json(response, 400, { error: "invalid_request" });
    }
    redirect.searchParams.set("state", state);
    const refusal = switches.cancelSignIn ? "access_denied" : switches.signInRefusal ? switches.signInRefusal : !switches.signUpsOpen && !drivers.has(switches.userId) ? "sign_ups_closed" : null;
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
    if (!grant || createHash("sha256").update(codeVerifier).digest("base64url") !== grant.challenge) return json(response, 400, { error: "invalid_request" });
    const token = randomUUID();
    sessions.set(token, grant.userId);
    driverOf(grant.userId).consent = currentConsent();
    json(response, 200, { token });
  };
  const setSharing = async (userId: string, request: IncomingMessage, response: ServerResponse) => {
    const { sharing, termsVersion, privacyVersion } = await readJson<{ sharing: boolean; termsVersion: string; privacyVersion: string }>(request);
    const driver = driverOf(userId);
    const isCurrent = termsVersion === switches.policyVersion && privacyVersion === switches.policyVersion;
    if (sharing && !isCurrent) return json(response, 403, { error: "consent_required" });
    if (isCurrent) driver.consent = currentConsent();
    driver.sharing = sharing;
    json(response, 200, profile(userId));
  };
  const setSetupSharing = async (userId: string, request: IncomingMessage, response: ServerResponse) => {
    driverOf(userId).shareSetups = (await readJson<{ shareSetups: boolean }>(request)).shareSetups;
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
  const requestUpload = async (userId: string, request: IncomingMessage, response: ServerResponse) => {
    const lap = await readJson<UploadRequest>(request);
    uploadRequests.push(lap);
    const driver = driverOf(userId);
    const known = uploads.get(lap.idempotencyKey);
    if (known) return known.status === "reserved" ? json(response, 201, ticket(known)) : json(response, 200, uploadAnswer(known));
    if (switches.uploadsPaused) return json(response, 503, { error: "uploads_paused" });
    if (!switches.invited) return json(response, 403, { error: "not_invited" });
    if (driver.consent?.termsVersion !== switches.policyVersion) return json(response, 403, { error: "consent_required" });
    if (!driver.sharing) return json(response, 403, { error: "sharing_off" });
    if (lap.lapTimeMs >= BEST_MS * 2) return json(response, 200, { status: "not_ranked", timeToBeatMs: BEST_MS });
    const upload: Upload = { id: randomUUID(), userId, status: "reserved", sha256: lap.sha256, bytes: lap.bytes, stored: false };
    uploads.set(lap.idempotencyKey, upload);
    json(response, 201, ticket(upload));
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
      control(await readJson<FakeOnlineControl>(request));
      return json(response, 200, switches);
    }
    if (name === "GET /__test__/stats") return json(response, 200, requests);
    if (switches.offline) return void request.socket.destroy();
    requests[name] = (requests[name] ?? 0) + 1;

    const { carId: _carId, trackId: _trackId, ...board } = BOARD;
    const boardFile = { ...board, generatedAt: ACCEPTED_AT };
    if (name === "GET /v1/index.json") return json(response, 200, { generatedAt: ACCEPTED_AT, boards: [{ ...BOARD, entries: 1, bestMs: BEST_MS }] });
    if (name === `GET /v1/boards/${BOARD.boardId}.json`) return json(response, 200, { ...boardFile, rows: [{
      rank: 1, lapId: "e2e-lap", driver: { userId: switches.userId, displayName: DISPLAY_NAME, avatarUrl: null }, lapTimeMs: BEST_MS,
      sectorTimesMs: null, gameVersion: "0.4.1", assists: null, acceptedAt: ACCEPTED_AT, hasRecording: true,
    }] });
    if (name === "GET /v1/policy") return json(response, 200, {
      termsVersion: switches.policyVersion, privacyVersion: switches.policyVersion,
      termsUrl: "https://raceiq.example/terms", privacyUrl: "https://raceiq.example/privacy",
    });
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
    if (name === "GET /v1/me/export") {
      const { displayName, avatarUrl, invited, sharing } = profile(userId);
      return json(response, 200, { exportedAt: new Date().toISOString(), account: { userId, displayName, avatarUrl, invited, sharing }, laps: [] });
    }
    if (switches.accountBlocked) return json(response, 403, { error: "account_blocked" });
    if (name === "GET /v1/me") return json(response, 200, profile(userId));
    if (name === "PUT /v1/me/sharing") return setSharing(userId, request, response);
    if (name === "PUT /v1/me/setups") return setSetupSharing(userId, request, response);
    if (name === "PUT /v1/me/name") return setName(userId, request, response);
    if (name === "POST /v1/uploads") return requestUpload(userId, request, response);
    if (/^DELETE \/v1\/laps\/[^/]+$/.test(name)) return void response.writeHead(204).end();
    const [, uploadId, complete] = /^(?:GET|POST) \/v1\/uploads\/([^/]+)(\/complete)?$/.exec(name) ?? [];
    const upload = [...uploads.values()].find((entry) => entry.id === uploadId && entry.userId === userId);
    if (!upload) return json(response, 404, { error: "not_found" });
    if (complete) {
      if (!upload.stored) return json(response, 409, { error: "file_missing" });
      upload.status = "waiting";
      return json(response, 202, uploadAnswer(upload));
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
  if (!address || typeof address === "string") throw new Error("The fake Online server did not bind a TCP port");
  origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    env: { RACEIQ_E2E_ONLINE_ORIGIN: origin, RACEIQ_BOARDS_URL: origin },
    requests,
    uploadRequests,
    driverOf,
    control,
    async close() {
      const closed = Promise.withResolvers<void>();
      server.close((error) => error ? closed.reject(error) : closed.resolve());
      server.closeAllConnections();
      await closed.promise;
    },
  };
}
