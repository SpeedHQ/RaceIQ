import { pitLaneFromStatus } from "../../detectors/strategy";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const f12025Strategy: AreaCallouts<"f1-2025", "strategy"> = {
  "fuel-warning": notBuilt("not-applicable", "F1 25 has no refuelling"),
  "fuel-to-finish": notBuilt("not-applicable", "F1 25 has no refuelling"),
  "push-now": notBuilt("not-applicable", "F1 25 has no refuelling"),
  "pit-lane": supported(pitLaneFromStatus),
};
