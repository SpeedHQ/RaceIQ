import geistUrl from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { startSpectateSceneWorker } from "@raceiq/lap-replay/spectate-scene-worker";
import { resolveCarModelSelection } from "../components/wireframe/resolve-car-model";
import { loadCarModelConfigs } from "../data/car-models";

// Worker canvas text does not inherit the document's @font-face registrations.
const markerFont = new FontFace("Geist Variable", `url("${geistUrl}")`, { weight: "100 900" });
// The client tsconfig describes window globals, not WorkerGlobalScope.fonts.
declare const fonts: FontFaceSet;
fonts.add(markerFont);
void markerFont.load().catch(() => { /* Use the theme's system fallback. */ });

startSpectateSceneWorker((request, gameId) => {
  // Its adapter registry is not shared across threads.
  initGameAdapters(gameId === "gt7");
  return { loadCarModelConfigs: () => loadCarModelConfigs(request), resolveCarModelSelection };
});
