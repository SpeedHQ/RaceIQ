import { liveRadarSemanticIds } from "@raceiq/telemetry-core/telemetry/live/semantics";
import { isSemanticMappedForGame } from "@raceiq/shared/telemetry/catalog/query";
console.log(liveRadarSemanticIds("lmu").map((id) => `${id}:${isSemanticMappedForGame(id, "lmu")}`).join("\n"));
