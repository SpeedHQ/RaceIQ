/* Adapted from Setup Ripple LMU by JojoJing (c) 2026, pinned commit 6239277da04a1f09027591aaa00fd047780b6efa.
 * https://github.com/jojojing-dev/setup-ripple/blob/6239277da04a1f09027591aaa00fd047780b6efa/setup-ripple-lmu.html
 * MIT License
 * Copyright (c) 2026 JojoJing
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type {
  CauseCategory, CauseId, EvidenceFinding, EvidenceId, SetupDirection, SideEffectId, SymptomTreeKind,
} from "@raceiq/shared/racing/tuning/causes";
import type { TireCorner } from "./tune-tire-symptoms";

/** Every tree kind, in the order trees at the same place are shown. */
export const TREE_KINDS = [
  "entry-understeer", "entry-oversteer", "mid-understeer", "mid-oversteer", "fast-understeer", "fast-oversteer",
  "power-understeer", "exit-oversteer", "exit-wheelspin", "front-lockup", "bump-instability",
  "pressure-high", "tyres-cold", "energy-shortfall",
] as const satisfies readonly SymptomTreeKind[];

export interface EvidenceRule {
  readonly id: EvidenceId;
  readonly supports?: readonly EvidenceFinding[];
  readonly contradicts?: readonly EvidenceFinding[];
  /** The cause is shown only with one of these findings, or with any measurement. */
  readonly required?: "any" | readonly EvidenceFinding[];
  /** Trees the rule applies to; every tree of the cause when absent. */
  readonly only?: readonly SymptomTreeKind[];
}

interface Knob {
  /** Rule-catalog names that reach this wheel; games name them differently. */
  readonly names: (wheel: TireCorner) => readonly string[];
  readonly direction: SetupDirection;
  readonly sideEffects: readonly [SideEffectId, ...SideEffectId[]];
}

interface CauseRowBase {
  readonly id: CauseId;
  readonly trees: readonly SymptomTreeKind[];
  readonly evidence: readonly EvidenceRule[];
}

export type CauseRow =
  | (CauseRowBase & {
    readonly category: Exclude<CauseCategory, "driver">;
    readonly knob: Knob | null;
    readonly architecture?: "lmdh" | "lmh-front-hybrid";
  })
  | (CauseRowBase & { readonly category: "driver" });

const FRONT_SLIDES: readonly SymptomTreeKind[] = ["entry-understeer", "mid-understeer", "fast-understeer", "power-understeer"];
const REAR_SLIDES: readonly SymptomTreeKind[] = ["entry-oversteer", "mid-oversteer", "fast-oversteer", "exit-oversteer"];
const BALANCE_TREES: readonly SymptomTreeKind[] = [...FRONT_SLIDES, ...REAR_SLIDES];

const MECHANICAL_SPEED: EvidenceRule = { id: "speed-spread", supports: ["all-speeds", "slow-only"], contradicts: ["fast-only"] };
const AERO_SPEED: EvidenceRule = { id: "speed-spread", supports: ["fast-only"], contradicts: ["all-speeds", "slow-only"] };

const WHEEL_NAMES: Record<TireCorner, string> = { FL: "Front Left", FR: "Front Right", RL: "Rear Left", RR: "Rear Right" };
const axle = (wheel: TireCorner) => (wheel.startsWith("F") ? "Front" : "Rear");
const named = (name: string) => () => [name];

export const CAUSES: readonly CauseRow[] = [
  {
    id: "front-mechanical", category: "mechanical", trees: FRONT_SLIDES, evidence: [MECHANICAL_SPEED],
    knob: { names: named("Front Anti-Roll Bar"), direction: "decrease", sideEffects: ["slower-steering-response"] },
  },
  {
    id: "rear-mechanical", category: "mechanical", trees: [...REAR_SLIDES, "exit-wheelspin"],
    evidence: [MECHANICAL_SPEED, { id: "rear-slip-split", supports: ["both-wheels"], only: ["exit-oversteer", "exit-wheelspin"] }],
    knob: { names: named("Rear Anti-Roll Bar"), direction: "decrease", sideEffects: ["less-rear-response"] },
  },
  {
    id: "aero-balance-rearward", category: "aero", trees: FRONT_SLIDES, evidence: [AERO_SPEED],
    knob: { names: named("Rear Wing"), direction: "decrease", sideEffects: ["less-high-speed-stability"] },
  },
  {
    id: "aero-balance-forward", category: "aero", trees: REAR_SLIDES, evidence: [AERO_SPEED],
    knob: { names: named("Rear Wing"), direction: "increase", sideEffects: ["less-top-speed", "more-high-speed-understeer"] },
  },
  {
    id: "brake-bias-forward", category: "brake", trees: ["entry-understeer", "front-lockup"],
    evidence: [
      { id: "brake-overlap", supports: ["high"], contradicts: ["low"] },
      { id: "lockup-steering", supports: ["both", "straight-line-only"], only: ["front-lockup"] },
    ],
    knob: { names: named("Brake Bias"), direction: "decrease", sideEffects: ["less-rear-stability-braking"] },
  },
  {
    id: "brake-bias-rearward", category: "brake", trees: ["entry-oversteer"],
    evidence: [{ id: "brake-overlap", supports: ["high"], contradicts: ["low"] }],
    knob: { names: named("Brake Bias"), direction: "increase", sideEffects: ["less-front-braking", "more-entry-understeer"] },
  },
  {
    id: "brake-pressure-high", category: "brake", trees: ["front-lockup"],
    evidence: [{ id: "lockup-steering", supports: ["straight-line-only"], contradicts: ["trail-braking-only"] }],
    knob: { names: named("Brake Pressure"), direction: "decrease", sideEffects: ["longer-braking"] },
  },
  {
    id: "diff-preload-high", category: "mechanical", trees: ["power-understeer"],
    evidence: [{ id: "throttle-onset", supports: ["high"], contradicts: ["low"] }],
    knob: { names: named("Diff Preload"), direction: "decrease", sideEffects: ["more-exit-oversteer"] },
  },
  {
    id: "diff-preload-low", category: "mechanical", trees: ["exit-oversteer", "exit-wheelspin"],
    evidence: [{ id: "rear-slip-split", supports: ["one-wheel"], contradicts: ["both-wheels"] }],
    knob: { names: named("Diff Preload"), direction: "increase", sideEffects: ["more-entry-understeer"] },
  },
  {
    id: "ride-height-low", category: "mechanical", trees: ["bump-instability"],
    evidence: [
      { id: "bottoming-axle", required: "any" },
      { id: "speed-spread", supports: ["fast-only"] },
      { id: "damper-range", supports: ["low"], contradicts: ["high"] },
    ],
    knob: { names: (wheel) => [`${axle(wheel)} Ride Height`], direction: "increase", sideEffects: ["less-high-speed-stability"] },
  },
  {
    id: "damping-soft", category: "mechanical", trees: ["bump-instability"],
    evidence: [{ id: "damper-range", required: "any", supports: ["high"], contradicts: ["low"] }],
    knob: { names: (wheel) => [`${axle(wheel)} Bump`], direction: "increase", sideEffects: ["harsher-over-kerbs"] },
  },
  {
    id: "cold-pressure-high", category: "tyre", trees: ["pressure-high"],
    evidence: [
      { id: "stint-spread", supports: ["whole-stint"], contradicts: ["late-only"] },
      { id: "pressure-gain", supports: ["low"] },
    ],
    knob: {
      names: (wheel) => [`${axle(wheel)} Tyre Pressure ${wheel}`, `${WHEEL_NAMES[wheel]} Tyre Pressure`],
      direction: "decrease", sideEffects: ["slower-warm-up"],
    },
  },
  {
    id: "tyre-overheating", category: "tyre", trees: ["pressure-high", ...BALANCE_TREES], knob: null,
    evidence: [
      { id: "axle-temperature", required: ["hot"], supports: ["hot"] },
      { id: "stint-spread", supports: ["late-only"], contradicts: ["early-only"] },
      { id: "pressure-gain", supports: ["high"] },
    ],
  },
  {
    id: "tyre-warm-up", category: "tyre", trees: ["tyres-cold", "front-lockup", ...BALANCE_TREES], knob: null,
    evidence: [
      { id: "axle-temperature", required: ["cold"] },
      { id: "stint-spread", supports: ["early-only"], contradicts: ["whole-stint", "late-only"] },
    ],
  },
  {
    id: "tyre-energy-low", category: "tyre", trees: ["tyres-cold"], knob: null,
    evidence: [
      { id: "axle-temperature", required: ["cold"] },
      { id: "stint-spread", supports: ["whole-stint"], contradicts: ["early-only"] },
    ],
  },
  {
    id: "hybrid-rear-regen", category: "hybrid", trees: ["entry-oversteer"], knob: null, architecture: "lmdh",
    evidence: [{ id: "regen-power", required: ["high"], supports: ["high"] }],
  },
  {
    id: "hybrid-front-regen", category: "hybrid", trees: ["front-lockup"], knob: null, architecture: "lmh-front-hybrid",
    evidence: [{ id: "regen-power", required: ["high"], supports: ["high"] }],
  },
  {
    id: "hybrid-front-deploy", category: "hybrid", trees: ["power-understeer"], knob: null, architecture: "lmh-front-hybrid",
    evidence: [{ id: "deploy-torque", required: ["high"], supports: ["high"] }],
  },
  {
    id: "energy-allocation-low", category: "hybrid", trees: ["energy-shortfall"], knob: null,
    evidence: [{ id: "energy-use", supports: ["low"], contradicts: ["high"] }],
  },
  {
    id: "energy-use-high", category: "hybrid", trees: ["energy-shortfall"], knob: null,
    evidence: [{ id: "energy-use", supports: ["high"], contradicts: ["low"] }],
  },
  {
    id: "driver-entry-speed", category: "driver", trees: ["entry-understeer", "mid-understeer", "entry-oversteer"],
    evidence: [{ id: "entry-speed", required: ["high"], supports: ["high"] }],
  },
  {
    id: "driver-brake-release", category: "driver", trees: ["front-lockup", "entry-oversteer"],
    evidence: [{ id: "lockup-steering", required: ["trail-braking-only"], supports: ["trail-braking-only"] }],
  },
  {
    id: "driver-throttle", category: "driver", trees: ["exit-oversteer", "exit-wheelspin"],
    evidence: [{ id: "throttle-rate", required: ["high"], supports: ["high"] }],
  },
  {
    id: "driver-kerb", category: "driver", trees: ["bump-instability"],
    evidence: [{ id: "kerb-contact", required: ["present"], supports: ["present"] }],
  },
];

/** What a change of this knob makes worse; empty when the catalog does not know the pair. */
export function changeSideEffects(component: string, direction: SetupDirection): SideEffectId[] {
  const effects = new Set<SideEffectId>();
  for (const row of CAUSES) {
    if (row.category === "driver" || row.knob?.direction !== direction) continue;
    const { names, sideEffects } = row.knob;
    if ((["FL", "FR", "RL", "RR"] as const).some((wheel) => names(wheel).includes(component))) {
      for (const effect of sideEffects) effects.add(effect);
    }
  }
  return [...effects];
}
