import { createHash, randomUUID } from "node:crypto";
import type { Profile, Upload as UploadState, UploadRequest, UploadTicket } from "@speedhq/live-client";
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

type Call = { url: URL; request: IncomingMessage; response: ServerResponse };
type DriverCall = Call & { token: string; userId: string };
type Driver = { consent: { termsVersion: string; privacyVersion: string; acceptedAt: string } | null; sharing: boolean; shareSetups: boolean; chosenName: string | null };
type Upload = { id: string; userId: string; status: "reserved" | "waiting" | "refused"; sha256: string };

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
    signedInWith: "discord", takenNames: [], nextNameChangeAt: null,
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
  const profile = (userId: string): Profile => {
    const { consent, sharing, shareSetups, chosenName } = driverOf(userId);
    return {
      userId, displayName: chosenName ?? DISPLAY_NAME, avatarUrl: null, invited: switches.invited, consent, sharing, shareSetups, email: "e2e@example.com",
      signedInWith: switches.signedInWith, nameChosen: chosenName !== null, nextNameChangeAt: switches.nextNameChangeAt,
    };
  };
  const uploadAnswer = ({ id, status }: Upload): UploadState => ({ id, status, reason: status === "refused" ? "file_mismatch" : null, rank: null });
  const ticket = ({ id }: Upload): UploadTicket => ({ id, status: "reserved", expiresAt: new Date(Date.now() + 600_000).toISOString() });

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
    const upload: Upload = { id: randomUUID(), userId, status: "reserved", sha256: lap.sha256 };
    uploads.set(lap.idempotencyKey, upload);
    json(response, 201, ticket(upload));
  };
  const receiveFile = async (upload: Upload, request: IncomingMessage, response: ServerResponse) => {
    const sha256 = createHash("sha256").update(await readBody(request)).digest("hex");
    if (upload.status !== "reserved") return json(response, 200, uploadAnswer(upload));
    upload.status = sha256 === upload.sha256 ? "waiting" : "refused";
    json(response, upload.status === "waiting" ? 202 : 200, uploadAnswer(upload));
  };

  const openRoutes: Record<string, (call: Call) => unknown> = {
    "POST /__test__/control": async ({ request, response }) => {
      control(await readJson<FakeOnlineControl>(request));
      json(response, 200, switches);
    },
    "GET /__test__/stats": ({ response }) => json(response, 200, requests),
    "GET /v1/index.json": ({ response }) => json(response, 200, { generatedAt: ACCEPTED_AT, boards: [{ ...BOARD, entries: 1, bestMs: BEST_MS }] }),
    [`GET /v1/boards/${BOARD.boardId}.json`]: ({ response }) => {
      const { carId: _carId, trackId: _trackId, ...board } = BOARD;
      json(response, 200, { ...board, generatedAt: ACCEPTED_AT, rows: [{
        rank: 1, lapId: "e2e-lap", driver: { userId: switches.userId, displayName: DISPLAY_NAME, avatarUrl: null }, lapTimeMs: BEST_MS,
        sectorTimesMs: null, gameVersion: "0.4.1", assists: null, aids: { ers: null, drs: null }, acceptedAt: ACCEPTED_AT, hasRecording: true,
      }] });
    },
    "GET /v1/policy": ({ response }) => json(response, 200, {
      termsVersion: switches.policyVersion, privacyVersion: switches.policyVersion,
      termsUrl: "https://raceiq.example/terms", privacyUrl: "https://raceiq.example/privacy",
    }),
    "GET /sign-in": ({ url, response }) => startSignIn(url, response),
    "POST /v1/auth/token": ({ request, response }) => exchangeCode(request, response),
    "POST /v1/accounts/gone": async ({ request, response }) => {
      if (switches.accountCheckFails) return json(response, 500, { error: "internal_error" });
      const { userIds } = await readJson<{ userIds: string[] }>(request);
      json(response, 200, { gone: userIds.filter((id) => !drivers.has(id)) });
    },
  };
  /** A blocked driver can still sign out, export and delete. */
  const ownerRoutes: Record<string, (call: DriverCall) => unknown> = {
    "POST /v1/auth/sign-out": ({ token, response }) => {
      sessions.delete(token);
      response.writeHead(204).end();
    },
    "DELETE /v1/me": ({ userId, response }) => {
      drivers.delete(userId);
      for (const [key, owner] of sessions) if (owner === userId) sessions.delete(key);
      json(response, 202, { status: "deleting" });
    },
    "GET /v1/me/export": ({ userId, response }) => {
      const { displayName, avatarUrl, invited, sharing } = profile(userId);
      json(response, 200, { exportedAt: new Date().toISOString(), account: { userId, displayName, avatarUrl, invited, sharing }, laps: [] });
    },
  };
  const driverRoutes: Record<string, (call: DriverCall) => unknown> = {
    "GET /v1/me": ({ userId, response }) => json(response, 200, profile(userId)),
    "PUT /v1/me/sharing": ({ userId, request, response }) => setSharing(userId, request, response),
    "PUT /v1/me/setups": ({ userId, request, response }) => setSetupSharing(userId, request, response),
    "PUT /v1/me/name": ({ userId, request, response }) => setName(userId, request, response),
    "POST /v1/uploads": ({ userId, request, response }) => requestUpload(userId, request, response),
  };
  const routeUpload = (name: string, { userId, request, response }: DriverCall) => {
    const [, uploadId, isFile] = /^(?:GET(?! .*\/file$)|PUT(?= .*\/file$)) \/v1\/uploads\/([^/]+)(\/file)?$/.exec(name) ?? [];
    const upload = [...uploads.values()].find((entry) => entry.id === uploadId && entry.userId === userId);
    if (!upload) return json(response, 404, { error: "not_found" });
    return isFile ? receiveFile(upload, request, response) : json(response, 200, uploadAnswer(upload));
  };

  const route = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", origin);
    const name = `${request.method} ${url.pathname}`;
    if (!url.pathname.startsWith("/__test__/")) {
      if (switches.offline) return void request.socket.destroy();
      requests[name] = (requests[name] ?? 0) + 1;
    }
    const call = { url, request, response };
    const open = openRoutes[name];
    if (open) return open(call);

    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
    const userId = sessions.get(token);
    if (!userId) return json(response, 401, { error: "sign_in_required" });
    const driverCall = { ...call, token, userId };
    const owner = ownerRoutes[name];
    if (owner) return owner(driverCall);
    if (switches.accountBlocked) return json(response, 403, { error: "account_blocked" });
    if (/^DELETE \/v1\/laps\/[^/]+$/.test(name)) return void response.writeHead(204).end();
    const handle = driverRoutes[name];
    return handle ? handle(driverCall) : routeUpload(name, driverCall);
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
