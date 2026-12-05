import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { initServerGameAdapters } from "../../src/games/init";
import { initMotecTargets } from "../../src/games/motec-init";
import { notifyDriverProfileLap } from "../../src/driver-profile/runner";

initGameAdapters();
initServerGameAdapters();
initMotecTargets();
registerDriverProfileLapNotifier(notifyDriverProfileLap);
