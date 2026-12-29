import { raceRoomTracks } from "@raceiq/game-raceroom-metadata/index";
import { ams2TrackCatalog, getAMS2CatalogTrack, getAMS2TrackLength, getAMS2DisplayTrackName, getAMS2SharedTrackName, injectDiscoveredAMS2Identity } from "@raceiq/game-ams2-metadata/index";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { readFileSync } from "node:fs";
import { TrackIdParamSchema, GameIdQuerySchema } from "@raceiq/shared/platform/http/route-schemas";
import { getLapCountsByTrack } from "@raceiq/backend-core/db/track-queries";
import { countTimeAttackRuns } from "@raceiq/db/time-attack-queries";
import { getTrackLengthMeters } from "@raceiq/backend-core/tracks/info";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { fmTrackCatalog } from "@raceiq/game-fm-2023-metadata/racing/tracks/catalogs/fm";
import { getF1Tracks } from "@raceiq/game-f1-2025-metadata/racing/tracks/catalogs/f1";
import { getAccTracks } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import { AC_EVO_FREE_ROAM_MAPS, getAcEvoTracks, getAcEvoTrackName } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getLMUTrack, getLMUTrackByAssetName, lmuTrackCatalog } from "@raceiq/game-lmu-metadata/catalog";
import { getLMUTrackOutline } from "@raceiq/game-lmu-metadata/track-boundaries";
import { createPackCache, gamePackFile } from "@raceiq/shared/platform/runtime/asset-packs";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { listDiscoveredTracks } from "@raceiq/db/discovered-tracks";
import { loadLabelledSegments } from "@raceiq/shared/racing/tracks/storage/meta";
import { turnNumbers } from "@raceiq/shared/racing/tracks/segment-label";
import type { GameId } from "@raceiq/shared/games/ids";
import { computeOutlineLength, getSharedTrackName, resolveTrackOutline } from "./support";
import { getTrackGeometry } from "./track-geometry";
import { getIRacingTrack, getAllIRacingTracks } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";

const lmuMapVersions = createPackCache<string, string>("lmu");
/** A missing map can arrive with its asset pack, so browsers must ask again. */
const MISSING_ASSET = { "Cache-Control": "no-store" };

function assetVersion(content: Uint8Array): string {
  return Bun.hash(content).toString(36);
}

function lmuMapUrl(boundariesSvg: string): string | null {
  const version = lmuMapVersions.resolve(boundariesSvg, () => {
    const file = gamePackFile("lmu", boundariesSvg);
    return file && assetVersion(readFileSync(file));
  });
  return version && `/api/lmu-assets/tracks/${encodeURIComponent(boundariesSvg.split("/").pop()!)}?v=${version}`;
}

function iRacingMapFile(ordinal: number): string | null {
  return gamePackFile("iracing", `iracing-track-maps/${ordinal}.svg`);
}

/** Turns in the curated segments /api/track-sectors serves; auto-detected turns are guesses, so they do not count. */
function countMappedCorners(trackId: string, gameId: GameId): number | null {
  const slug = getSharedTrackName(trackId, gameId);
  if (!slug) return null;
  let count = 0;
  for (const segment of loadLabelledSegments(slug, gameId)) {
    if (segment.type === "corner") count += Math.max(1, turnNumbers(segment).length);
  }
  return count || null;
}

export const trackCatalogInfoRoutes = new Hono()
  .get("/api/lmu-assets/tracks/:asset", (c) => {
    const track = getLMUTrackByAssetName(c.req.param("asset"));
    const file = track ? gamePackFile("lmu", track.boundariesSvg) : null;
    if (!file) return c.json({ error: "LMU track asset not found" }, 404, MISSING_ASSET);
    const svg = readFileSync(file);
    const cacheControl = c.req.query("v") === assetVersion(svg) ? "private, max-age=31536000, immutable" : "private, max-age=3600";
    return new Response(svg, {
      headers: { "Content-Type": "image/svg+xml", "Cache-Control": cacheControl },
    });
  })
  .get("/api/ac-evo-assets/free-roam/:asset", (c) => {
    const map = AC_EVO_FREE_ROAM_MAPS.find((entry) => entry.mapSvg === `free-roam/${c.req.param("asset")}`);
    const file = map ? gamePackFile("ac-evo", map.mapSvg) : null;
    if (!file) return c.json({ error: "AC Evo free-roam map not found" }, 404, MISSING_ASSET);
    return new Response(readFileSync(file), {
      headers: { "Content-Type": "image/svg+xml", "Cache-Control": "private, max-age=3600" },
    });
  })
  .get("/api/iracing-assets/tracks/:trackId", (c): Response => {
    const ordinal = Number(c.req.param("trackId"));
    const track = getIRacingTrack(ordinal);
    const file = track ? iRacingMapFile(ordinal) : null;
    if (!file) return c.json({ error: "iRacing track asset not found" }, 404, MISSING_ASSET);
    return new Response(readFileSync(file), {
      headers: {
        "Content-Type": "image/svg+xml",
        "Cache-Control": "private, max-age=3600",
      },
    });
  })


  // GET /api/tracks/:trackId (info)
  .get("/api/tracks/:trackId",
    zValidator("param", TrackIdParamSchema),
    (c) => {
      const identity = c.req.valid("param").trackId;
      if (c.req.query("gameId") === "raceroom") {
        const track = raceRoomTracks.find(track => track.id === identity);
        return track ? c.json(track) : c.json({ error: "Track not found" }, 404);
      }
      const trackId = Number(identity);
      if (!Number.isInteger(trackId)) return c.json({ error: "Track not found" }, 404);
      const track = fmTrackCatalog.get(trackId);
      if (!track) return c.json({ error: "Track not found" }, 404);
      return c.json({ id: String(trackId), ...track });
    }
  )

  // GET /api/track-name/:trackId — plain text
  .get(
    "/api/track-name/:trackId",
    zValidator("param", TrackIdParamSchema),
    zValidator("query", GameIdQuerySchema),
    (c) => {
      const trackKey = c.req.valid("param").trackId;
      const { gameId } = c.req.valid("query");
      if (gameId === "lmu") return c.text(getLMUTrack(trackKey)?.name ?? trackKey);
      if (gameId === "ac-evo") return c.text(getAcEvoTrackName(trackKey) ?? trackKey);
      if (gameId === "iracing") return c.text(getIRacingTrack(Number(trackKey))?.name ?? "Unknown track");
      const serverAdapter = gameId ? tryGetServerGame(gameId) : undefined;
      if (serverAdapter) return c.text(serverAdapter.getTrackName(trackKey));
      return c.text(resolveTrackName(trackKey, gameId));
    },
  );

export const trackCatalogRoutes = new Hono()

  // GET /api/tracks — list all tracks with outline availability and lap counts
  .get("/api/tracks",
    async (c) => {
      const gameId = c.req.query("gameId");

      if (gameId === "f1-2025") {
        const f1Tracks = getF1Tracks();
        const lapCounts = await getLapCountsByTrack("f1-2025");
        const tracks = Array.from(f1Tracks.entries()).map(([id, info]) => {
          const trackId = String(id);
          const hasBundled = !!getTrackGeometry("f1-2025")?.outline(trackId, { sharedName: info.commonTrackName });
          return {
            id: trackId,
            name: info.name,
            location: info.location,
            country: info.country,
            variant: info.variant,
            lengthKm: info.lengthKm,
            hasOutline: hasBundled,
            outlineSource: hasBundled ? "bundled" : null,
            commonTrackName: info.commonTrackName || null,
            createdAt: null,
            lapCount: lapCounts.get(trackId) ?? 0,
            cornerCount: countMappedCorners(trackId, "f1-2025"),
          };
        });
        tracks.sort((a, b) => a.name.localeCompare(b.name));
        return c.json(tracks);
      }

      if (gameId === "acc") {
        const accTracks = getAccTracks();
        const lapCounts = await getLapCountsByTrack("acc");
        const tracks = Array.from(accTracks.entries()).map(([id, info]) => {
          const trackId = String(id);
          const outline = getTrackGeometry("acc")?.outline(trackId, { sharedName: info.commonTrackName ?? undefined }) ?? null;
          const hasBundled = !!outline;
          return {
            id: trackId,
            name: info.name,
            location: "",
            country: "",
            variant: info.variant,
            lengthKm: Math.round(computeOutlineLength(outline) / 10) / 100,
            hasOutline: hasBundled,
            outlineSource: hasBundled ? "bundled" : null,
            createdAt: null,
            lapCount: lapCounts.get(trackId) ?? 0,
            cornerCount: countMappedCorners(trackId, "acc"),
          };
        });
        tracks.sort((a, b) => a.name.localeCompare(b.name));
        return c.json(tracks);
      }

      if (gameId === "ac-evo") {
        const lapCounts = await getLapCountsByTrack("ac-evo");
        // A live free-roam session registers its world as a discovered track; list it once, as the road map below.
        const freeRoamIds = new Set(AC_EVO_FREE_ROAM_MAPS.map((map) => map.id));
        const circuits = Array.from(getAcEvoTracks().entries()).filter(([id]) => !freeRoamIds.has(id));
        const tracks = await Promise.all(circuits.map(async ([id, info]) => {
          const outline = await resolveTrackOutline(id, "ac-evo");
          return {
            id,
            name: info.name,
            location: "",
            country: "",
            variant: info.variant,
            lengthKm: Math.round((getTrackLengthMeters("ac-evo", id, info.commonTrackName || undefined) ?? 0) / 10) / 100,
            hasOutline: !!outline?.points.length,
            outlineSource: outline?.points.length ? outline.source : null,
            createdAt: null,
            lapCount: lapCounts.get(id) ?? 0,
            cornerCount: outline?.closed === false ? null : countMappedCorners(id, "ac-evo"),
          };
        }));
        // Free-roam worlds have no laps or circuit outline; their detail page is the road map.
        const freeRoam = await Promise.all(AC_EVO_FREE_ROAM_MAPS.map(async (map) => ({
          id: map.id,
          name: map.name,
          location: "",
          country: "",
          variant: map.variant,
          lengthKm: 0,
          hasOutline: false,
          hasMap: gamePackFile("ac-evo", map.mapSvg) !== null,
          mapUrl: gamePackFile("ac-evo", map.mapSvg) && `/api/ac-evo-assets/${map.mapSvg}`,
          satelliteUrl: `/api/replay/evo-scene/satellite?map=${map.key}`,
          roadChartUrl: `/api/replay/evo-scene/road-chart?map=${map.key}`,
          category: "free-roam",
          outlineSource: null,
          createdAt: null,
          // Free-roam drives are recordings: the time attack runs saved on this map.
          lapCount: await countTimeAttackRuns(map.key),
          cornerCount: null,
        })));
        tracks.sort((a, b) => a.name.localeCompare(b.name) || a.variant.localeCompare(b.variant));
        return c.json([...tracks, ...freeRoam]);
      }
      if (gameId === "lmu") {
        const lapCounts = await getLapCountsByTrack("lmu");
        const tracks = lmuTrackCatalog.map((track) => {
          const mapUrl = lmuMapUrl(track.boundariesSvg);
          return {
            id: track.id,
            name: track.name,
            location: track.location,
            country: track.countryCode,
            variant: track.layout,
            lengthKm: track.lengthKm,
            category: track.event,
            commonTrackName: track.commonTrackName ?? null,
            hasOutline: false,
            hasMap: mapUrl !== null,
            mapUrl,
            outlineSource: mapUrl ? "extracted" : null,
            createdAt: null,
            lapCount: lapCounts.get(track.id) ?? 0,
            cornerCount: countMappedCorners(track.id, "lmu"),
          };
        });
        const discovered = (await listDiscoveredTracks("lmu")).map((track) => ({
          id: track.trackId,
          name: track.name,
          location: "",
          country: "",
          variant: "",
          lengthKm: 0,
          category: "discovered",
          commonTrackName: null,
          hasOutline: getLMUTrackOutline(track.trackId) != null,
          hasMap: getLMUTrackOutline(track.trackId) != null,
          mapUrl: null,
          outlineSource: getLMUTrackOutline(track.trackId) ? "extracted" : null,
          createdAt: track.createdAt,
          lapCount: lapCounts.get(track.trackId) ?? 0,
          cornerCount: countMappedCorners(track.trackId, "lmu"),
        }));
        return c.json([...tracks, ...discovered].sort((left, right) => left.name.localeCompare(right.name)));
      }

      if (gameId === "raceroom") {
        const [counts, discovered] = await Promise.all([getLapCountsByTrack(gameId), listDiscoveredTracks(gameId)]);
        const tracks = new Map(raceRoomTracks.map(track => [track.id, { ...track, createdAt: null as string | null }]));
        for (const track of discovered) {
          const known = tracks.get(track.trackId);
          tracks.set(track.trackId, { ...known, id: track.trackId, name: known?.name ?? track.name, createdAt: track.createdAt,
            circuitId: known?.circuitId ?? "", circuitName: known?.circuitName ?? track.name, variant: known?.variant ?? "",
            commonTrackName: known?.commonTrackName ?? null, maxVehicles: known?.maxVehicles ?? 0 });
        }
        return c.json([...tracks.values()].map(track => {
          return {
            ...track, name: track.circuitName, location: "", country: "", category: "",
            lengthKm: 0,
            hasOutline: false, hasMap: false, mapUrl: null,
            outlineSource: null,
            commonTrackName: track.commonTrackName, lapCount: counts.get(track.id) ?? 0,
          };
        }).sort((a, b) => a.name.localeCompare(b.name)));
      }
      if (gameId === "ams2") {
        const counts = await getLapCountsByTrack("ams2");
        const identities = new Map(ams2TrackCatalog.map(track => [track.id, { trackId: track.id, createdAt: null as string | null }]));
        const discovered = await listDiscoveredTracks("ams2");
        injectDiscoveredAMS2Identity([], discovered);
        for (const track of discovered) {
          const catalog=getAMS2CatalogTrack(track.trackId);
          if(catalog && catalog.id !== track.trackId) identities.delete(catalog.id);
          identities.set(track.trackId, track);
        }
        const tracks = [...identities.values()].map(track => {
          const catalogTrack = getAMS2CatalogTrack(track.trackId);
          const extracted = getTrackGeometry("ams2")?.boundaries(track.trackId) != null;
          const hasOutline = extracted;
          return {id: track.trackId, name: getAMS2DisplayTrackName(track.trackId), location: "", country: "", variant: catalogTrack?.variant ?? "",
            lengthKm: (getAMS2TrackLength(track.trackId) ?? catalogTrack?.lengthM ?? getTrackLengthMeters("ams2", track.trackId) ?? 0) / 1000,
            category: "", hasOutline, hasMap: hasOutline, mapUrl: null,
            outlineSource: extracted ? "extracted" : null, commonTrackName: getAMS2SharedTrackName(track.trackId) ?? null,
            createdAt: track.createdAt, lapCount: counts.get(track.trackId) ?? 0, cornerCount: countMappedCorners(track.trackId, "ams2")};
        });
        return c.json(tracks.sort((a, b) => a.name.localeCompare(b.name)));
      }
      if (gameId === "iracing") {
        const lapCounts = await getLapCountsByTrack("iracing");
        const catalogTracks = getAllIRacingTracks();
        const catalogIds = new Set(
          catalogTracks.map((track) => String(track.ordinal)),
        );
        const catalogEntries = catalogTracks.map((info) => {
          const hasOfficialSvg = !!info.mapUrl && iRacingMapFile(info.ordinal) !== null;
          const hasOutline = hasOfficialSvg;
          return {
            id: String(info.ordinal),
            name: info.name,
            location: info.location,
            country: info.country,
            variant: info.variant,
            lengthKm: info.lengthKm,
            category: info.category,
            cornersPerLap: info.cornersPerLap,
            pitRoadSpeedLimitMph: info.pitRoadSpeedLimitMph,
            numberPitStalls: info.numberPitStalls,
            maxCars: info.maxCars,
            nightLighting: info.nightLighting,
            rainEnabled: info.rainEnabled,
            latitude: info.latitude,
            longitude: info.longitude,
            timeZone: info.timeZone,
            pitMapUrl: info.pitMapUrl || null,
            startFinishMapUrl: info.startFinishMapUrl || null,
            turnsMapUrl: info.turnsMapUrl || null,
            hasOutline,
            hasMap: hasOutline,
            mapUrl: hasOfficialSvg
              ? `/api/iracing-assets/tracks/${info.ordinal}`
              : null,
            outlineSource: hasOfficialSvg ? "official-svg" : null,
            commonTrackName: info.commonTrackName || null,
            createdAt: null,
            lapCount: lapCounts.get(String(info.ordinal)) ?? 0,
            cornerCount: countMappedCorners(String(info.ordinal), "iracing"),
          };
        });
        const discoveredOnly = (await listDiscoveredTracks("iracing"))
          .filter((track) => !catalogIds.has(track.trackId))
          .map((track) => ({
            id: track.trackId,
            name: track.name,
            location: "",
            country: "",
            variant: "",
            lengthKm: 0,
            category: "",
            cornersPerLap: null,
            pitRoadSpeedLimitMph: null,
            numberPitStalls: null,
            maxCars: null,
            nightLighting: null,
            rainEnabled: null,
            latitude: null,
            longitude: null,
            timeZone: null,
            pitMapUrl: null,
            startFinishMapUrl: null,
            turnsMapUrl: null,
            hasOutline: false,
            hasMap: false,
            mapUrl: null,
            outlineSource: null,
            commonTrackName: null,
            createdAt: track.createdAt,
            lapCount: lapCounts.get(track.trackId) ?? 0,
            cornerCount: countMappedCorners(track.trackId, "iracing"),
          }));
        const tracks = [...catalogEntries, ...discoveredOnly];
        tracks.sort((a, b) => {
          if (a.hasOutline !== b.hasOutline) {
            return a.hasOutline ? -1 : 1;
          }
          return a.name.localeCompare(b.name) ||
            a.variant.localeCompare(b.variant);
        });
        return c.json(tracks);
      }

      if (gameId !== "fm-2023") {
        return c.json({ error: `unknown or missing gameId: ${gameId ?? "(none)"}` }, 400);
      }

      const lapCounts = await getLapCountsByTrack("fm-2023");
      const tracks = Array.from(fmTrackCatalog.entries()).map(([ordinal, info]) => {
        const trackId = String(ordinal);
        const hasBundled = !!getTrackGeometry("fm-2023")?.outline(trackId);
        return {
          id: trackId,
          name: info.name,
          location: info.location,
          country: info.country,
          variant: info.variant,
          lengthKm: info.lengthKm,
          hasOutline: hasBundled,
          outlineSource: hasBundled ? "bundled" : null,
          createdAt: null,
          lapCount: lapCounts.get(trackId) ?? 0,
          cornerCount: countMappedCorners(trackId, "fm-2023"),
        };
      });
      // Sort: tracks with outlines first, then alphabetically
      tracks.sort((a, b) => {
        if (a.hasOutline !== b.hasOutline) return a.hasOutline ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      return c.json(tracks);
    }
  );
