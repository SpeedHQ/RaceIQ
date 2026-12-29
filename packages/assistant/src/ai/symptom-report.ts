import type { TuneSymptoms } from "@raceiq/backend-core/ai/tune-symptoms";
import { formatTireTempSymptoms } from "@raceiq/backend-core/ai/tune-tire-symptoms";
import { formatDamperSymptoms } from "@raceiq/backend-core/ai/tune-damper-symptoms";
import { formatWeightTransferSymptoms } from "@raceiq/backend-core/ai/tune-weight-transfer";

export function formatSymptomReport(agg: TuneSymptoms["aggregate"], cornerLines: string): string {
  const pressure = agg.tyrePressure
    ? `Tyre pressure delta vs target (psi): FL ${agg.tyrePressure.FL.toFixed(1)}, FR ${agg.tyrePressure.FR.toFixed(1)}, RL ${agg.tyrePressure.RL.toFixed(1)}, RR ${agg.tyrePressure.RR.toFixed(1)}`
    : "Tyre pressure data unavailable for this game.";

  return `Overall balance: ${agg.balance}
Understeer corners: ${agg.understeerCorners.join(", ") || "none"}
Oversteer corners: ${agg.oversteerCorners.join(", ") || "none"}
Brake lockup corners: ${agg.lockupCorners.join(", ") || "none"}
Suspension bottoming corners: ${agg.bottomingCorners.join(", ") || "none"}
${pressure}
${formatTireTempSymptoms(agg.tyreTemp)}
${formatDamperSymptoms(agg.damper)}
${formatWeightTransferSymptoms(agg.weightTransfer)}

Per-corner detail:
${cornerLines || "  (no corners detected)"}`;
}
