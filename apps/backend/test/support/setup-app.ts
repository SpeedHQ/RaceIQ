import "./setup-strategy";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { initMotecTargets } from "../../src/games/motec-init";

initGameAdapters();
initMotecTargets();
registerDriverProfileLapNotifier(() => {});
