import type { GameId } from "@raceiq/shared/games/ids";
import { GAME_PACK_TAG_PREFIX, gamePackArchiveName, GamePackInfoSchema, gamePackTag, type GamePackInfo } from "@raceiq/shared/platform/runtime/asset-packs";
import { isCompatiblePackageVersion, latestReleaseLocation, releaseTagVersion } from "@raceiq/shared/platform/runtime/package-release";
import type { GamePackError } from "@raceiq/shared/platform/runtime/version-info";
import { Data, Effect, Schedule } from "effect";

const RESPONSE_TIMEOUT_MS = 30_000;
const FIRST_RETRY_DELAY_MS = 2_000;
const RETRIES = 2;

export type AssetPackFetch = (url: string, init: { signal: AbortSignal; redirect?: "manual" }) => Promise<Response>;

export class PackInstallError extends Data.TaggedError("PackInstallError")<{ reason: GamePackError; cause: unknown }> {}

export interface PackReleaseOptions {
  /** The releases page of the pack repository. */
  releasesUrl: string;
  fetchImpl: AssetPackFetch;
  responseTimeoutMs?: number;
  firstRetryDelayMs?: number;
}

export const attempt = <T>(reason: GamePackError, run: (signal: AbortSignal) => Promise<T>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new PackInstallError({ reason, cause }) });

export const fail = (reason: GamePackError, message: string) => Effect.fail(new PackInstallError({ reason, cause: new Error(message) }));

export const responseTimeout = (what: string, { responseTimeoutMs }: PackReleaseOptions) => ({
  duration: responseTimeoutMs ?? RESPONSE_TIMEOUT_MS,
  orElse: () => fail("network", `${what} got no response`),
});

export const networkRetries = ({ firstRetryDelayMs }: PackReleaseOptions) => ({
  times: RETRIES,
  schedule: Schedule.exponential(firstRetryDelayMs ?? FIRST_RETRY_DELAY_MS),
  while: (error: PackInstallError) => error.reason === "network",
});

export const releaseFileUrl = ({ releasesUrl }: PackReleaseOptions, version: string, file: string) => `${releasesUrl}/download/${gamePackTag(version)}/${file}`;

/** The newest release when this app can read it, else the one its descriptor names. */
export const findRelease = (required: string, options: PackReleaseOptions): Effect.Effect<string, PackInstallError> =>
  attempt("network", (signal) => latestReleaseLocation(options.fetchImpl, `${options.releasesUrl}/latest`, signal)).pipe(
    Effect.timeoutOrElse(responseTimeout("The newest pack release", options)),
    Effect.map((location) => {
      const version = releaseTagVersion(location, GAME_PACK_TAG_PREFIX);
      return version !== null && isCompatiblePackageVersion(version, required) ? version : required;
    }),
  );

const readInfoOf = (gameId: GameId, version: string, options: PackReleaseOptions) => {
  const file = gamePackArchiveName(gameId, version).replace(/\.zip$/, ".json");
  return Effect.gen(function* () {
    const response = yield* attempt("network", (signal) => options.fetchImpl(releaseFileUrl(options, version, file), { signal }));
    if (response.status === 404) return yield* fail("not-found", `The release has no ${file}`);
    if (response.status !== 200) return yield* fail("network", `${file} failed (${response.status})`);
    const content = yield* attempt("network", () => response.text());
    const info = yield* Effect.try({
      try: () => GamePackInfoSchema.parse(JSON.parse(content)),
      catch: (cause) => new PackInstallError({ reason: "invalid-archive", cause }),
    });
    if (info.gameId !== gameId || info.packageVersion !== version) return yield* fail("invalid-archive", `${file} describes ${info.gameId} ${info.packageVersion}`);
    return info;
  }).pipe(
    Effect.timeoutOrElse(responseTimeout(file, options)),
    Effect.retry(networkRetries(options)),
  );
};

/** Reads what `release` offers for one game. A release that lacks the game or describes it wrongly is skipped for the one in the descriptor. */
export const readPackInfo = (gameId: GameId, release: string, required: string, options: PackReleaseOptions): Effect.Effect<GamePackInfo, PackInstallError> =>
  readInfoOf(gameId, release, options).pipe(
    Effect.catch((error) => error.reason === "network" || release === required ? Effect.fail(error) : readInfoOf(gameId, required, options)),
  );
