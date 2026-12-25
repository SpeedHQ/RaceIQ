import { Hono } from "hono";
import { retireWorkerArchives } from "@raceiq/worker-pool/client";
import { sceneError, sceneHeaders, type SceneResources } from "./packet";

/** Installed game content that venues are read from. */
export interface SceneInstall {
  /** Whether the content on disk is still what this installation was opened from. */
  current(): boolean;
  /** Release handles on the installation; called once, when it is retired. */
  close?(): void;
}

export interface SceneVenue {
  resources: SceneResources;
  /** Manifest fields beyond the resource directory, such as the venue's track lines. */
  manifest?: Record<string, unknown>;
}

interface SceneVenueRequest {
  /** Identifies the venue and the content it is built from; requests with equal keys share one generation. */
  key: string;
  /** Index or decode the venue. A `Response` is the error to send when the venue cannot be resolved. */
  build(): SceneVenue | Response | Promise<SceneVenue>;
  /** Sent with 422 when `build` throws. */
  buildError: string;
  /** Whether this venue's own files are unchanged; omit when the installation's `current` covers them. */
  current?(): boolean;
}

interface SceneGame<Install extends SceneInstall> {
  /** Names the game in error messages. */
  name: string;
  /** Route prefix, such as `/api/replay/evo-scene`. */
  prefix: string;
  /** Venues kept ready or loading at once. */
  maxScenes: number;
  /** Open the installed content, or return nothing when the game is not installed. */
  open(): Install | undefined;
}

interface SceneVenues<Install extends SceneInstall> {
  /** The current installation, opening it on first use. Throws when it cannot be opened. */
  install(): Install | undefined;
  /** The current installation, or the 503 response to send without one. */
  requireInstall(): Install | Response;
  /** Answer a venue request with its manifest, building the venue on first use. */
  serve(resolve: (install: Install) => SceneVenueRequest | Response): Promise<Response>;
  /** `GET <prefix>/resources/:token/:kind/:id`: the assets of a served venue. */
  routes: Hono;
}

interface Generation {
  token: string;
  key: string;
  venue: Promise<SceneVenue | Response>;
  /** Its manifest has been served. A generation still loading holds its slot and is never evicted. */
  ready: boolean;
  current(): boolean;
}

interface Source<Install> {
  install: Install;
  /** Ordered from least to most recently used. */
  scenes: Map<string, Generation>;
}

const tokenPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * The lifecycle every game's track scene shares: one open installation, a bounded set of venue generations
 * addressed by unguessable tokens, and expiry as soon as the installed content changes.
 */
export function createSceneVenues<Install extends SceneInstall>({ name, prefix, maxScenes, open }: SceneGame<Install>): SceneVenues<Install> {
  let active: Source<Install> | undefined;

  function retire(source: Source<Install>): void {
    active = undefined;
    retireWorkerArchives();
    try { source.install.close?.(); } catch { /* Retired generations must stay inaccessible. */ }
  }

  function source(): Source<Install> | undefined {
    if (active) {
      if (active.install.current()) return active;
      retire(active);
    }
    const install = open();
    if (install) active = { install, scenes: new Map() };
    return active;
  }

  function requireSource(): Source<Install> | Response {
    try {
      return source() ?? sceneError(503, `${name} installation unavailable`);
    } catch {
      return sceneError(503, `Cannot open ${name} installation`);
    }
  }

  function touch({ scenes }: Source<Install>, generation: Generation): void {
    if (scenes.delete(generation.token)) scenes.set(generation.token, generation);
  }

  /** The generation already serving this request's key, or a new one (evicting an idle one at capacity). */
  function acquire(scenes: Map<string, Generation>, request: SceneVenueRequest): Generation | Response {
    for (const scene of scenes.values()) {
      if (scene.key === request.key) return scene;
    }
    if (scenes.size >= maxScenes) {
      let idle: Generation | undefined;
      for (const scene of scenes.values()) {
        if (scene.ready) {
          idle = scene;
          break;
        }
      }
      if (!idle) return sceneError(503, `${name} scene readers are busy`);
      scenes.delete(idle.token);
    }
    const { build } = request;
    const generation: Generation = {
      token: crypto.randomUUID(), key: request.key, venue: (async () => build())(),
      ready: false, current: request.current ?? (() => true),
    };
    scenes.set(generation.token, generation);
    return generation;
  }

  /** An error response when the source or generation changed while the venue loaded. */
  function loadedStale(current: Source<Install>, generation: Generation): Response | undefined {
    const { token } = generation;
    if (active !== current || !current.scenes.has(token)) return sceneError(503, `${name} scene changed during loading`);
    if (!current.install.current()) {
      retire(current);
      return sceneError(503, `${name} installation changed`);
    }
    if (!generation.current()) {
      current.scenes.delete(token);
      return sceneError(503, `${name} scene changed during loading`);
    }
    return undefined;
  }

  const expired = () => sceneError(404, `${name} scene generation expired`);

  return {
    install: () => source()?.install,
    requireInstall() {
      const current = requireSource();
      return current instanceof Response ? current : current.install;
    },
    async serve(resolve) {
      const current = requireSource();
      if (current instanceof Response) return current;
      const request = resolve(current.install);
      if (request instanceof Response) return request;
      const generation = acquire(current.scenes, request);
      if (generation instanceof Response) return generation;
      const { token } = generation;
      const { scenes } = current;
      let venue: SceneVenue | Response;
      try {
        venue = await generation.venue;
      } catch {
        scenes.delete(token);
        return sceneError(422, request.buildError);
      }
      if (venue instanceof Response) {
        scenes.delete(token);
        return venue.clone();
      }
      const stale = loadedStale(current, generation);
      if (stale) return stale;
      generation.ready = true;
      touch(current, generation);
      return Response.json({ ...venue.resources.directory, ...venue.manifest, resourceBase: `${prefix}/resources/${token}` }, { headers: sceneHeaders });
    },
    routes: new Hono().get(`${prefix}/resources/:token/:kind/:id`, async c => {
      const { token, kind, id } = c.req.param();
      if (token.length !== 36 || !tokenPattern.test(token)) return sceneError(400, `Invalid ${name} scene token`);
      const current = active;
      const generation = current?.scenes.get(token);
      let venue: SceneVenue | Response | undefined;
      try {
        venue = await generation?.venue;
      } catch { /* A venue that failed to build has no assets. */ }
      if (!current || !generation || !venue || venue instanceof Response) return sceneError(404, `${name} scene generation not found`);
      // The venue may have finished loading after its installation was retired.
      if (active !== current) return expired();
      if (!current.install.current()) {
        retire(current);
        return expired();
      }
      if (!generation.current()) {
        current.scenes.delete(token);
        return expired();
      }

      const response = await venue.resources.resource(kind, id);
      // Another request may have retired this installation while the asset decoded.
      if (active !== current) return expired();
      if (kind !== "cell" && !current.install.current()) {
        retire(current);
        return expired();
      }
      if (response.ok) touch(current, generation);
      return response;
    }),
  };
}
