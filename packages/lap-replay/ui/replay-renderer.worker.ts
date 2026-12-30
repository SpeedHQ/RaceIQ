import geistUrl from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { startSpectateSceneWorker } from "./spectate-scene-worker";
import { resolveCarModelSelection } from "@raceiq/client-platform/models/resolve-car-model";
import { loadCarModelConfigs } from "@raceiq/client-platform/models/car-models";

// Worker canvas text does not inherit the document's @font-face registrations.
const markerFont = new FontFace("Geist Variable", `url("${geistUrl}")`, { weight: "100 900" });
// The UI tsconfig describes window globals, not WorkerGlobalScope.fonts.
declare const fonts: FontFaceSet;
fonts.add(markerFont);
void markerFont.load().catch(() => { /* Use the theme's system fallback. */ });

startSpectateSceneWorker((request, gameId) => {
  // Its adapter registry is not shared across threads.
  initGameAdapters({ gt7: gameId === "gt7" });
  return { loadCarModelConfigs: () => loadCarModelConfigs(request), resolveCarModelSelection };
});
