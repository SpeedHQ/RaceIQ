import { afterEach } from "bun:test";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { GameId } from "@raceiq/shared/games/ids";
import { starterKindOf, type ActiveOverlayLayout, type DisplayedOverlayLayout } from "../../contracts/active-layout";
import type { OverlayHostStatus, OverlayLayoutV1, OverlayPlacement, OverlayWidget } from "../../contracts/layout";
import { starterPresetLayout } from "../../contracts/overlay-starter-presets";
import { MAX_OVERLAY_PRESETS_PER_GAME, compareOverlayPresets, overlayPresetNamesEqual, type OverlayPresetV1 } from "../../contracts/presets";

const nativeFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = nativeFetch; });

export const HOST_STOPPED: OverlayHostStatus = { state: "stopped", editing: false, monitors: [], hideHotkey: "Alt+1", hideHotkeyRegistered: true, talkKey: null, talkKeyRegistered: null };

export function placement(widget: OverlayWidget, x = 0, y = 0, width = 420, height = 260): OverlayPlacement {
  return { id: `test-${widget}`, widget, enabled: true, monitor: null, x, y, width, height, opacity: 1 };
}

export function layoutOf(...placements: OverlayPlacement[]): OverlayLayoutV1 {
  return { version: 1, unit: "metric", placements };
}

export function savedLayout(id: string, gameId: GameId, name: string, layout: OverlayLayoutV1): OverlayPresetV1 {
  return { id, gameId, name, layout, updatedAt: "2026-01-01T00:00:00.000Z" };
}

interface RequestLog { method: string; path: string; gameId: GameId | null; body: Record<string, unknown> | null }
type Answer = Response | undefined;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const failure = (error: string, status: number) => json({ error }, status);

/** Answers the overlay requests from memory. The real routes are tested in test/integration. */
export class OverlayApi {
  static install(...args: ConstructorParameters<typeof OverlayApi>): OverlayApi {
    return new OverlayApi(...args);
  }

  presets: OverlayPresetV1[] = [];
  selections: Partial<Record<GameId, string>> = {};
  displayedGame: GameId | null = null;
  host: OverlayHostStatus = HOST_STOPPED;
  settings: Record<string, unknown> = { ...DEFAULT_DISPLAY_SETTINGS };
  readonly requests: RequestLog[] = [];
  /** Answers a request before the normal handling. */
  intercept: (request: RequestLog) => Answer = () => undefined;

  constructor() {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const request: RequestLog = {
        method: init?.method ?? "GET",
        path: decodeURIComponent(new URL(String(input), "http://localhost").pathname),
        gameId: headers.get("X-Game-Id") as GameId | null,
        body: typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null,
      };
      this.requests.push(request);
      return this.intercept(request) ?? this.answer(request);
    }) as typeof fetch;
  }

  activate(gameId: GameId, name: string, layout: OverlayLayoutV1): void {
    const id = `${gameId}-${name}`;
    this.presets.push(savedLayout(id, gameId, name, layout));
    this.selections[gameId] = id;
    this.displayedGame = gameId;
  }

  active(gameId: GameId): ActiveOverlayLayout {
    const preset = this.presets.find((entry) => entry.gameId === gameId && entry.id === this.selections[gameId]);
    if (preset) return { gameId, selection: preset.id, layout: preset.layout };
    const selection = this.selections[gameId];
    const kind = (selection && starterKindOf(selection)) || "race";
    return { gameId, selection: `starter:${kind}`, layout: starterPresetLayout(kind, gameId, "metric", { width: 1920, height: 1080 }) };
  }

  names(gameId: GameId): string[] {
    return this.list(gameId).map((preset) => preset.name);
  }

  sent(method: string, path: string): RequestLog[] {
    return this.requests.filter((request) => request.method === method && request.path.startsWith(path));
  }

  private list(gameId: GameId): OverlayPresetV1[] {
    return this.presets.filter((preset) => preset.gameId === gameId).sort(compareOverlayPresets);
  }

  private displayed(): DisplayedOverlayLayout {
    return this.displayedGame ? this.active(this.displayedGame) : { gameId: null, selection: null, layout: null };
  }

  private answer({ method, path, gameId, body }: RequestLog): Response {
    if (path === "/api/overlays/displayed-layout") return json(this.displayed());
    if (path === "/api/overlays/active-layout") return this.activeLayout(method, gameId!, body);
    if (path === "/api/overlays/presets") return json({ presets: this.list(gameId!) });
    if (path.startsWith("/api/overlays/presets/")) return this.preset(method, gameId!, path.split("/").at(-1)!, body);
    if (path === "/api/overlays/host/editing") this.host = { ...this.host, editing: body!.editing === true };
    if (path.startsWith("/api/overlays/host")) return json(this.host);
    if (path === "/api/settings") {
      if (method === "PUT") this.settings = { ...this.settings, ...body };
      return json(this.settings);
    }
    return failure("not-found", 404);
  }

  private activeLayout(method: string, gameId: GameId, body: Record<string, unknown> | null): Response {
    if (method === "PUT") {
      const selection = body!.selection as string;
      if (!starterKindOf(selection) && !this.list(gameId).some((preset) => preset.id === selection)) return failure("not-found", 404);
      this.selections[gameId] = selection;
    }
    return json(this.active(gameId));
  }

  private preset(method: string, gameId: GameId, id: string, body: Record<string, unknown> | null): Response {
    const others = this.list(gameId).filter((preset) => preset.id !== id);
    const exists = others.length < this.list(gameId).length;
    if (method === "DELETE") {
      this.presets = this.presets.filter((preset) => preset.id !== id);
      return exists ? new Response(null, { status: 204 }) : failure("not-found", 404);
    }
    const { name, layout } = body as { name: string; layout: OverlayLayoutV1 };
    if (others.some((preset) => overlayPresetNamesEqual(preset.name, name))) return failure("duplicate-name", 409);
    if (!exists && others.length >= MAX_OVERLAY_PRESETS_PER_GAME) return failure("preset-limit", 409);
    const saved = savedLayout(id, gameId, name, layout);
    this.presets = [...this.presets.filter((preset) => preset.id !== id), saved];
    return json(saved);
  }
}
