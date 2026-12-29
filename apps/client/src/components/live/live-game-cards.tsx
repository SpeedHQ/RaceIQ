import type { ReactNode } from "react";
import { carDamageFromView } from "@raceiq/frontend-pure/car-damage";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { m } from "@raceiq/client-platform/messages";
import { liveDashboardForGame } from "@raceiq/client-platform/routes/game-routes";
import { f1LiveCards } from "../f1/F1LiveCards";
import { IRacingLiveCards } from "../iracing/IRacingLiveCards";
import { LmuPlayerData } from "../lmu/LmuPlayerData";
import { CarDamageSection } from "../telemetry/CarDamageSection";

/** Cards for values that only one game sends: two columns, and full width under them. */
export interface GameCards {
  left?: ReactNode;
  right?: ReactNode;
  wide?: ReactNode;
}

export function liveGameCards(view: LiveTelemetryView): GameCards {
  switch (liveDashboardForGame(view.simulator)) {
    case "f1": return f1LiveCards(view);
    case "iracing": return { right: <IRacingLiveCards view={view} /> };
    case "acc": {
      const damage = carDamageFromView(view);
      return { right: damage && <CarDamageSection damage={damage} labels={{ title: m.f1live_section_damage(), allClear: m.f1live_damage_all_clear() }} /> };
    }
    case "lmu": return { wide: <LmuPlayerData
      values={view.valuesBySemanticId}
      units={view.unitsBySemanticId}
      states={Object.fromEntries(Object.entries(view.statusBySemanticId).map(([id, status]) => [id, status.resolution]))}
      freshness={Object.fromEntries(Object.entries(view.statusBySemanticId).map(([id, status]) => [id, status.freshness]))}
      context={view.lmu}
      referenceTime={{ domain: "wall-clock", milliseconds: view.receivedAtMs }}
    /> };
    case "forza": return {};
  }
}
