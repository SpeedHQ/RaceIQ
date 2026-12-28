/**
 * AC EVO `.carsetup` semantic mapping.
 *
 * Files are protobuf wire format with no shipped schema. `carsetup-wire.ts`
 * decodes the raw tree and spans; this module maps known field numbers to
 * human-readable labels, summaries, and setup knob values.
 *
 * Observed layout (Audi R8 LMS GT3 Evo II, Brands Hatch):
 *   #1      msg   fuel/strategy block (fuel load, pit strategy?)
 *   #2 x4   msg   per-corner tyre/spring block (FL, FR, RL, RR)
 *   #3 x4   msg   per-corner damper block
 *   #4 x4   msg   per-corner alignment block (pressure/camber/toe)
 *   #5      msg   brakes/misc
 *   #6      msg   aero (floats + packed bytes)
 *   #7      msg   misc
 *   #9      str   preset id, e.g. "ks_audi_r8_lms_gt3_evo_2_preset_..."
 *   #10     varint flags
 *
 * Field-number → meaning mapping is provisional; keep the generic tree in
 * `raw` so callers (and the AI setup engineer) can inspect everything.
 */
import { readFile } from "node:fs/promises";
import { parseCarSetup, type CarSetupFile, type WireField } from "./carsetup-wire";
import type { SetupCapabilityRange, SetupContentRow, SetupContentSection } from "@raceiq/shared/racing/setups/content";

/**
 * The car slug embedded in a preset id, or null.
 *
 * AC EVO preset ids look like
 * `ks_audi_r8_lms_gt3_evo_2_preset_r8gt3_mech_1_preset_r8gt3_visual_1`:
 * a `ks_` vendor prefix, the car slug, then one `_preset_<name>` segment per
 * preset layer. The slug between them is exactly the car's folder name under
 * `Car Setups/`, so a dropped file identifies its own car.
 *
 * Returns the raw slug only — the caller is expected to validate it against the
 * canonical roster and treat a non-match as "unknown" rather than trusting this
 * string. The `_preset_` delimiter is an observed convention, not a documented
 * one, and a car whose own slug contained `_preset_` would split early.
 */
export function carSlugFromPresetId(presetId: string | null | undefined): string | null {
  if (!presetId) return null;
  const body = presetId.replace(/^ks_/, "");
  const idx = body.indexOf("_preset_");
  const slug = (idx === -1 ? body : body.slice(0, idx)).trim();
  return slug || null;
}

/** Read and parse a `.carsetup` file from disk. */
export async function readCarSetupFile(filePath: string): Promise<CarSetupFile | null> {
  try {
    return parseCarSetup(await readFile(filePath));
  } catch {
    return null;
  }
}

/** Render decoded tree as compact text (for AI context / debugging). */
export function formatCarSetup(setup: CarSetupFile, fields = setup.raw, indent = ""): string {
  const lines: string[] = [];
  for (const f of fields) {
    if (f.type === "message") {
      lines.push(`${indent}#${f.no} {`);
      lines.push(formatCarSetup(setup, f.fields, `${indent}  `));
      lines.push(`${indent}}`);
    } else if (f.type === "float") {
      lines.push(`${indent}#${f.no} = ${+f.value.toFixed(4)}`);
    } else if (f.type === "fixed64") {
      lines.push(`${indent}#${f.no} = ${f.double}`);
    } else if (f.type === "varint") {
      lines.push(`${indent}#${f.no} = ${f.value}`);
    } else if (f.type === "string") {
      lines.push(`${indent}#${f.no} = ${JSON.stringify(f.value)}`);
    } else {
      lines.push(`${indent}#${f.no} = ${f.floats ? `floats[${f.floats.map((v) => +v.toFixed(4)).join(", ")}]` : `0x${f.hex}`}`);
    }
  }
  return lines.join("\n");
}

interface Corner {
  title: string;
  knob: string;
  axle: "front" | "rear";
}

/** Order of the per-corner #2/#3/#4 blocks. */
const CORNERS: readonly Corner[] = [
  { title: "Front left", knob: "frontLeft", axle: "front" },
  { title: "Front right", knob: "frontRight", axle: "front" },
  { title: "Rear left", knob: "rearLeft", axle: "rear" },
  { title: "Rear right", knob: "rearRight", axle: "rear" },
];

/**
 * Known anti-roll bar click numbers keyed by stiffness in kN/m.
 * Audi R8 LMS GT3 Evo II (Brands Hatch saves): click 1 = min, 3 = max,
 * default 3. Verified: click 1 → 16 kN/m, click 3 → 28 kN/m; click 2 → 22
 * assumed (even 6 kN/m step). Per-car table — extend as more saves are mapped.
 */
export const ARB_CLICK_BY_KNM: Record<number, number> = { 16: 1, 22: 2, 28: 3 };

/**
 * Map an ARB stiffness (kN/m) to a click number, tolerating float noise and
 * small per-car offsets: nearest table key within ±1 kN/m, else null.
 */
export function arbClickFromKnm(kNm: number): number | null {
  let best: number | null = null;
  let bestDiff = Infinity;
  for (const [key, click] of Object.entries(ARB_CLICK_BY_KNM)) {
    const diff = Math.abs(Number(key) - kNm);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = click;
    }
  }
  return bestDiff <= 1 ? best : null;
}

function num(f: WireField | undefined): number | null {
  if (!f) return null;
  if (f.type === "float") return +f.value.toFixed(4);
  if (f.type === "fixed64") return f.double;
  if (f.type === "varint") return Number(f.value);
  return null;
}

type MessageField = Extract<WireField, { type: "message" }>;

function messages(fields: readonly WireField[], no: number): MessageField[] {
  return fields.filter((f): f is MessageField => f.no === no && f.type === "message");
}

function fieldNum(fields: readonly WireField[] | undefined, no: number): number | null {
  return num(fields?.find((f) => f.no === no));
}

/** Front and rear anti-roll bar values from the mechanical block's packed #1 pair. */
function arbPair(mech: MessageField): readonly [front: number, rear: number] | null {
  const packed = mech.fields.find((f): f is Extract<WireField, { type: "bytes" }> => f.no === 1 && f.type === "bytes");
  if (packed?.floats?.length !== 2) return null;
  return [packed.floats[0]!, packed.floats[1]!];
}

/**
 * Bumpstop range per corner (FL, FR, RL, RR) in metres, from the #2 corner
 * spring blocks: #2.#3 = { #1 range, #2 rate } (verified against the in-game
 * bumpstop slider, see SPRING_GUESSES). proto3 omits a zero range, so a present
 * #3 block without #1 is 0 m. Null unless all four corners carry the block.
 */
export function carSetupBumpstopRanges(setup: CarSetupFile): [number, number, number, number] | null {
  const corners = messages(setup.raw, 2);
  if (corners.length !== 4) return null;
  const ranges: number[] = [];
  for (const corner of corners) {
    const bumpstop = messages(corner.fields, 3)[0];
    if (!bumpstop) return null;
    const range = bumpstop.fields.find(f => f.no === 1);
    if (range && range.type !== "float") return null;
    ranges.push(range ? range.value : 0);
  }
  return ranges.every(Number.isFinite) ? ranges as [number, number, number, number] : null;
}

function fmt(v: number): string {
  return Number.isInteger(v) ? String(v) : String(+v.toFixed(4));
}

/** Leaf fields of a message rendered as labelled rows.
 *
 *  `guesses` maps a wire-number path (e.g. "#4" or "#2.#1", relative to the
 *  message being rendered) to a human label (verified via slider diffing).
 *  Fields with no label are omitted from the UI — the raw decode script is
 *  the place to inspect unmapped wire fields. */
/** A guess entry: plain label, or label + `fixed` for values stored in the
 *  file that have no in-game slider (fixed physics params — UI greys them). */
type GuessEntry = string | { label: string; fixed: true };

type LeafField = Exclude<WireField, MessageField>;

function leafValue(f: LeafField, clicks: boolean): string | null {
  if (f.type === "bytes") return f.floats ? f.floats.map((v) => fmt(+v.toFixed(4))).join(" / ") : `0x${f.hex}`;
  if (f.type === "string") return f.value;
  const v = num(f);
  if (v == null) return null;
  return clicks ? `${fmt(v)} clicks` : fmt(v);
}

function leafRow(f: LeafField, guess: GuessEntry): SetupContentRow | null {
  const { label, fixed }: { label: string; fixed?: true } = typeof guess === "string" ? { label: guess } : guess;
  const value = leafValue(f, !fixed && (label === "Slow bump" || label === "Slow rebound"));
  return value == null ? null : { label, value, fixed };
}

function genericRows(fields: readonly WireField[], guesses: Record<string, GuessEntry>, path = ""): SetupContentRow[] {
  const rows: SetupContentRow[] = [];
  for (const f of fields) {
    if (f.type === "message") {
      rows.push(...genericRows(f.fields, guesses, `${path}#${f.no}.`));
      continue;
    }
    const guess = guesses[`${path}#${f.no}`];
    const row = guess == null ? null : leafRow(f, guess);
    if (row) rows.push(row);
  }
  return rows;
}

/** Field-name labels verified (or strongly evidenced) via single-slider save
 *  diffing against real saves plus the known ACE setup-screen layout.
 *  Unlabelled wire fields are hidden from the UI by genericRows. */
const ALIGNMENT_GUESSES: Record<string, string> = {
  // #3 is Toe (confirmed; promoted to real label in summarizeCarSetup)
  // #4 is NOT Toe (front-only constant, e.g. -0.0138) — leave raw
  "#5": "Caster", // front ~6.4–6.7°; rear ~3.6–3.8 also moves with caster edits; derived twin at #5/#6 tracks camber/toe live
  // #6 is a computed twin of toe (tiny signed radians), not the slider input — left unlabelled so it stays hidden
  // #7 tyre compound — captured explicitly and shown under Fuel & strategy
};
const SPRING_GUESSES: Record<string, GuessEntry> = {
  // Verified on the Audi R8 GT3 Evo II: in-game FL bumpstop rate 1500 N / range 5
  // clicks matches the #3 block (0.048 m, 1500), so #3 is the adjustable bumpstop
  // and #2 is the fixed packer pair (-0.023, 1000).
  "#2.#1": { label: "Packer range", fixed: true }, // small signed metres (-0.023); no in-game slider
  "#2.#2": { label: "Packer rate", fixed: true }, // 1000; per-car constant, no slider
  "#3.#1": "Bumpstop range", // metres (0.048) behind the in-game clicks slider
  "#3.#2": "Bumpstop rate", // N (1500); adjustable in-game
};
const DAMPER_GUESSES: Record<string, GuessEntry> = {
  "#1": "Slow bump", // clicks (8); matches ACE "Slow bump" slider
  "#2": { label: "Slow bump rate", fixed: true }, // 8000; per-car rate, not a click count
  "#3": "Slow rebound", // clicks (8); matches ACE "Slow rebound" slider
  "#4": { label: "Slow rebound rate", fixed: true }, // 6000; per-car rate, not a click count
};
const ELECTRONICS_GUESSES: Record<string, string> = {
  "#1": "TC", // 5→12 when TC set to 12
  "#2": "TC2", // 5→7
  "#3": "ABS", // 5→4
  "#5": "Telemetry laps", // 10→20 when telemetry laps set to 20
  // ERS (F1) — NOT yet mapped; encoding unclear. Observations (SF25, Brands Hatch):
  //   #8: 3 when UI deploy map 4; absent when UI map 1 (looks 0-indexed) — BUT
  //       switching heat charging deploy→charge also wiped #8 and set #9 40→0.01,
  //       and #11 stayed 2 through the heat-mode change, so #11 is not heat mode.
  //   Heat mode may be encoded implicitly (charge = #8 absent + #9 ≈ 0), or the UI
  //   resets deploy/recharge on mode switch. Needs in-game verification before labeling.
};
const MECH_GUESSES: Record<string, string> = {
  "#2": "Steering ratio", // GT3: 14→15 alongside a steer-ratio change; F1 default 14
};

type SetupRanges = Record<string, SetupCapabilityRange> | null | undefined;

function withRange(row: SetupContentRow, n: number, ranges: SetupRanges, key: string): SetupContentRow {
  const r = ranges?.[key];
  if (!r || "status" in r) return row;
  return { ...row, num: n, min: r.min, max: r.max };
}

/**
 * Values may be plain clicks (single digits) or per-car stiffness in N/m
 * (verified Audi R8 GT3 Evo II front click→stiffness: 1→16, (2→22 assumed),
 * 3→28 kN/m). Range from setup-ranges.json is in clicks, so only attach it
 * when we have a click number.
 */
function arbRow(raw: number, ranges: SetupRanges, key: string): SetupContentRow {
  // In-game the ARB sliders are plain click values (single digits) — show raw.
  if (raw <= 100) return withRange({ label: "Anti-roll bar", value: fmt(raw) }, raw, ranges, key);
  const kNm = raw / 1000;
  const click = arbClickFromKnm(kNm);
  if (click == null) return { label: "Anti-roll bar", value: `${fmt(kNm)} kN/m` };
  return withRange({ label: "Anti-roll bar", value: `${click} (${fmt(kNm)} kN/m)` }, click, ranges, key);
}

/**
 * #1 — mechanical/brakes/diff (verified against a Ferrari SF25 "F1 default"
 * save with known slider values, plus the Audi R8 GT3 Evo II saves):
 *   #1.#1 floats[2]  front/rear anti-roll bar stiffness (74000/20000 N/m for
 *                    ARB clicks 8/4; GT3 pair moved when ARBs were changed)
 *   #1.#3.#1 brake bias (55, within extracted 50–65) · #1.#3.#2 brake power (100)
 *   #1.#4 diff: #1 power (0.2) · #2 coast (0.25) · #3 preload (45 Nm)
 */
function mechanicalSections(mech: MessageField, ranges: SetupRanges): SetupContentSection[] {
  const front: SetupContentRow[] = [];
  const rear: SetupContentRow[] = [];
  const rows: SetupContentRow[] = [];

  const arb = arbPair(mech);
  if (arb) {
    front.push(arbRow(arb[0], ranges, "frontARB"));
    rear.push(arbRow(arb[1], ranges, "rearARB"));
  }
  // Brake power (#3.#2) is a fixed per-car value, not tunable in-game — hide it.
  const bias = fieldNum(messages(mech.fields, 3)[0]?.fields, 1);
  if (bias != null) front.push(withRange({ label: "Brake bias", value: `${fmt(bias)}% front` }, bias, ranges, "brakeBias"));

  const diff = messages(mech.fields, 4)[0]?.fields;
  const power = fieldNum(diff, 1);
  const coast = fieldNum(diff, 2);
  const preload = fieldNum(diff, 3);
  if (power != null) rows.push({ label: "Diff power", value: fmt(power), fixed: true });
  if (coast != null) rows.push({ label: "Diff coast", value: fmt(coast), fixed: true });
  if (preload != null) rear.push(withRange({ label: "Differential preload", value: `${fmt(preload)} Nm` }, preload, ranges, "diffPreload"));

  // #2 — steering ratio (verified: GT3 14→15 alongside a steer-ratio change;
  // F1 default 14) — belongs on the Front card.
  const steer = fieldNum(mech.fields, 2);
  if (steer == null) rows.push(...genericRows(mech.fields, MECH_GUESSES));
  else front.push(withRange({ label: "Steer ratio", value: fmt(steer) }, steer, ranges, "steerRatio"));

  return [
    { title: "Front", rows: front },
    { title: "Rear", rows: rear },
    { title: "Mechanical & brakes", rows },
  ];
}

/** Range keys: pressure is per-wheel; camber/toe ranges are per-axle in setup-ranges.json. */
function alignmentRows(align: MessageField, corner: Corner, ranges: SetupRanges): SetupContentRow[] {
  const rows: SetupContentRow[] = [];
  const pressure = fieldNum(align.fields, 1);
  const camber = fieldNum(align.fields, 2);
  // #3 — toe, raw slider value (verified: FL 0.1→0.06 matched the toe slider edit).
  // proto3 omits zero-valued fields, so an absent #3 means toe 0 — always render.
  const toe = fieldNum(align.fields, 3) ?? 0;
  if (pressure != null) rows.push(withRange({ label: "Tyre pressure", value: `${fmt(pressure)} psi` }, pressure, ranges, `${corner.knob}TyrePressure`));
  rows.push(withRange({ label: "Toe", value: fmt(toe) }, toe, ranges, `${corner.axle}Toe`));
  if (camber != null) rows.push(withRange({ label: "Camber", value: `${fmt(camber)}°` }, camber, ranges, `${corner.axle}Camber`));
  rows.push(...genericRows(align.fields, ALIGNMENT_GUESSES));
  return rows;
}

function springRows(spring: MessageField): SetupContentRow[] {
  const rows = genericRows(spring.fields, SPRING_GUESSES);
  const rate = fieldNum(spring.fields, 1);
  if (rate != null) rows.unshift({ label: "Wheel rate", value: `${fmt(rate / 1000)} kN/m` });
  return rows;
}

function cornerSections(setup: CarSetupFile, ranges: SetupRanges): SetupContentSection[] {
  const springs = messages(setup.raw, 2);
  const dampers = messages(setup.raw, 3);
  const alignment = messages(setup.raw, 4);
  return CORNERS.map((corner, i) => {
    const align = alignment[i];
    const spring = springs[i];
    const damper = dampers[i];
    return {
      title: corner.title,
      rows: [
        ...(align ? alignmentRows(align, corner, ranges) : []),
        ...(spring ? springRows(spring) : []),
        ...(damper ? genericRows(damper.fields, DAMPER_GUESSES) : []),
      ],
    };
  });
}

/** #5 — electronics/assists (TC/ABS-style click values). */
function electronicsRows(setup: CarSetupFile): SetupContentRow[] {
  const electronics = messages(setup.raw, 5)[0];
  if (!electronics) return [];
  const rows = genericRows(electronics.fields, ELECTRONICS_GUESSES);
  // #4 — engine map, 0-indexed (verified: UI map 6 stored as 5; absent at default).
  const engineMap = fieldNum(electronics.fields, 4);
  if (engineMap != null) rows.unshift({ label: "Engine map", value: fmt(engineMap + 1) });
  return rows;
}

/**
 * #6 — aero & ride height (verified by slider diffing + F1 default save:
 * front wing 7 / rear wing 14 landed at #4/#5):
 * #2 front ride height, #3 rear ride height, #4 front wing, #5 rear wing
 * (verified: Audi save 55/75/–/4 vs extracted ranges 54–70 / 60–90 / null / 1–6).
 */
const AERO_ROWS = [
  { no: 2, label: "Front ride height", key: "frontRideHeight", unit: " mm" },
  { no: 3, label: "Rear ride height", key: "rearRideHeight", unit: " mm" },
  { no: 4, label: "Front wing", key: "frontWing", unit: "" },
  { no: 5, label: "Rear wing", key: "rearWing", unit: "" },
] as const;

function aeroRows(setup: CarSetupFile, ranges: SetupRanges): SetupContentRow[] {
  const aero = messages(setup.raw, 6)[0];
  const rows: SetupContentRow[] = [];
  for (const { no, label, key, unit } of AERO_ROWS) {
    const v = fieldNum(aero?.fields, no);
    if (v != null) rows.push(withRange({ label, value: `${fmt(v)}${unit}` }, v, ranges, key));
  }
  return rows;
}

/** #7 tyre compound is car-wide, not per-corner: the first corner that stores one speaks for the car. */
function tyreCompoundIndex(setup: CarSetupFile): number | null {
  for (const align of messages(setup.raw, 4).slice(0, CORNERS.length)) {
    const compound = fieldNum(align.fields, 7);
    if (compound != null) return compound;
  }
  return null;
}

/**
 * #7 — fuel: #7.#1 fuel load in litres (verified twice: 30 within extracted
 * 1–120; F1 slider 14 stored as 14, prior 60). ERS deploy/recharge/heat-charging
 * are NOT persisted in .carsetup (F1 save diff showed no change).
 */
function fuelRows(setup: CarSetupFile, ranges: SetupRanges): SetupContentRow[] {
  const rows: SetupContentRow[] = [];
  const fuelLoad = fieldNum(messages(setup.raw, 7)[0]?.fields, 1);
  if (fuelLoad != null) rows.push(withRange({ label: "Fuel load", value: `${fmt(fuelLoad)} L` }, fuelLoad, ranges, "fuel"));
  // No per-car display-name mapping exists for the compound index.
  const compound = tyreCompoundIndex(setup);
  if (compound != null) rows.push({ label: "Tyre compound", value: fmt(compound) });
  return rows;
}

/**
 * Map the decoded wire tree to labelled, human-readable sections for the UI.
 *
 * Only field numbers we're confident about (per the observed layout in the
 * module header) get friendly labels — tyre pressure/camber from the #4
 * alignment blocks, spring rate from the #2 corner blocks, fuel from #1.
 * Everything else keeps its wire number so we never mislabel a value; those
 * rows still read better than the raw tree because they're grouped per
 * corner/system.
 */
export function summarizeCarSetup(
  setup: CarSetupFile,
  ranges?: Record<string, SetupCapabilityRange> | null,
): SetupContentSection[] {
  const mech = messages(setup.raw, 1)[0];
  const sections: SetupContentSection[] = [
    ...(mech ? mechanicalSections(mech, ranges) : []),
    ...cornerSections(setup, ranges),
    { title: "Electronics", rows: electronicsRows(setup) },
    { title: "Aero & ride height", rows: aeroRows(setup, ranges) },
    { title: "Fuel & strategy", rows: fuelRows(setup, ranges) },
  ];
  return sections.filter((s) => s.rows.length > 0);
}

type KnobValue = [key: string, value: number];

function finiteKnobs(knobs: ReadonlyArray<readonly [key: string, value: number | null]>): KnobValue[] {
  return knobs.filter((knob): knob is KnobValue => knob[1] != null && Number.isFinite(knob[1]));
}

function arbClick(raw: number): number | null {
  return raw > 100 ? arbClickFromKnm(raw / 1000) : raw;
}

/** Fields of the first field numbered `no`, when that field is a message. */
function nestedFields(fields: readonly WireField[] | undefined, no: number): readonly WireField[] | undefined {
  const f = fields?.find((candidate) => candidate.no === no);
  return f?.type === "message" ? f.fields : undefined;
}

function mechanicalKnobs(setup: CarSetupFile): KnobValue[] {
  const mech = messages(setup.raw, 1)[0];
  if (!mech) return [];
  const arb = arbPair(mech);
  return finiteKnobs([
    ["frontARB", arb ? arbClick(arb[0]) : null],
    ["rearARB", arb ? arbClick(arb[1]) : null],
    ["brakeBias", fieldNum(nestedFields(mech.fields, 3), 1)],
    ["steerRatio", fieldNum(mech.fields, 2)],
    ["diffPreload", fieldNum(nestedFields(mech.fields, 4), 3)],
  ]);
}

function alignmentKnobs(align: MessageField, corner: Corner): KnobValue[] {
  return [
    ...finiteKnobs([[`${corner.knob}TyrePressure`, fieldNum(align.fields, 1)]]),
    // proto3 omits zero-valued fields — absent toe means 0.
    [`${corner.axle}Toe`, fieldNum(align.fields, 3) ?? 0],
    ...finiteKnobs([[`${corner.axle}Camber`, fieldNum(align.fields, 2)]]),
  ];
}

/** Per-corner springs (#2), dampers (#3) and alignment (#4), FL, FR, RL, RR. */
function cornerKnobs(setup: CarSetupFile): KnobValue[] {
  const springs = messages(setup.raw, 2);
  const dampers = messages(setup.raw, 3);
  const alignment = messages(setup.raw, 4);
  return CORNERS.flatMap((corner, i) => {
    const align = alignment[i];
    const bump = fieldNum(dampers[i]?.fields, 1);
    const rebound = fieldNum(dampers[i]?.fields, 3);
    return [
      ...(align ? alignmentKnobs(align, corner) : []),
      ...finiteKnobs([
        [`${corner.axle}SpringRate`, fieldNum(springs[i]?.fields, 1)],
        [`${corner.knob}Bump`, bump],
        [`${corner.knob}Rebound`, rebound],
        [`${corner.axle}Bump`, bump],
        [`${corner.axle}Rebound`, rebound],
      ]),
    ];
  });
}

/** Electronics (#5), aero and ride height (#6), fuel load in litres (#7). */
function carWideKnobs(setup: CarSetupFile): KnobValue[] {
  const electronics = messages(setup.raw, 5)[0]?.fields;
  const aero = messages(setup.raw, 6)[0]?.fields;
  // Engine map is 0-indexed in the file, 1-indexed in the UI.
  const engineMap = fieldNum(electronics, 4);
  return finiteKnobs([
    ["tc", fieldNum(electronics, 1)],
    ["tc2", fieldNum(electronics, 2)],
    ["abs", fieldNum(electronics, 3)],
    ["engineMap", engineMap == null ? null : engineMap + 1],
    ["frontRideHeight", fieldNum(aero, 2)],
    ["rearRideHeight", fieldNum(aero, 3)],
    ["frontWing", fieldNum(aero, 4)],
    ["rearWing", fieldNum(aero, 5)],
    ["fuel", fieldNum(messages(setup.raw, 7)[0]?.fields, 1)],
  ]);
}

/**
 * Flatten a decoded `.carsetup` into a plain object keyed by the knob path
 * names `packages/backend-core/setups/rules/catalog.ts` and `packages/shared/games/ac-evo/setup-ranges.json`
 * use (`frontARB`, `brakeBias`, `frontLeftTyrePressure`, ...), so
 * `getAllKnobStates`/`describeKnobs` return real current values instead of "?".
 *
 * Only fields whose meaning is verified (see summarizeCarSetup) are emitted.
 * ARB stiffness values (N/m) are converted to click numbers via
 * ARB_CLICK_BY_KNM and omitted when the stiffness isn't in the table —
 * never feed the model a raw N/m value as a click count.
 */
export function carSetupToKnobValues(setup: CarSetupFile): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of [...mechanicalKnobs(setup), ...cornerKnobs(setup), ...carWideKnobs(setup)]) {
    // Per-axle knobs are listed once per corner; the left corner's value wins.
    if (out[key] === undefined) out[key] = value;
  }
  return out;
}
