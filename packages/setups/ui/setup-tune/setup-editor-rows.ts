import type { SetupContentRow, SetupContentSection } from "@raceiq/shared/racing/setups/content";
import { m } from "@raceiq/client-platform/messages";
import type { SetupEditorGroup } from "./setup-editor-adapter";
import type { SetupPart } from "./setup-parts";

export interface SetupCell {
  knob: string;
  /** Full name including the corner or axle it acts on. */
  name: string;
  help: string;
  parts: readonly SetupPart[];
  source: SetupContentRow;
  column: "front" | "rear" | "full";
}

interface SetupRow {
  label: string;
  cells: readonly SetupCell[];
}

interface SetupRowGroup {
  title: string;
  /** Whether the rows split into front and rear columns. */
  paired: boolean;
  rows: readonly SetupRow[];
}

const AXLE_NAMES = [m.setup_editor_name_front, m.setup_editor_name_rear];
const CORNER_NAMES = [m.setup_editor_name_front_left, m.setup_editor_name_front_right, m.setup_editor_name_rear_left, m.setup_editor_name_rear_right];
const SIDE_NAMES = [m.setup_editor_row_left, m.setup_editor_row_right];

/** Lays a car's settings out as front/rear rows; a setting the car lacks at one end takes the full width under its own name. */
export function setupEditorRows(sections: readonly SetupContentSection[], editorGroups: readonly SetupEditorGroup[]) {
  const sources = new Map(sections.flatMap((section) => section.rows.flatMap((row) => (row.knob && !row.fixed ? [[row.knob, row] as const] : []))));
  const placed = new Set<string>();
  const groups: SetupRowGroup[] = [];
  for (const group of editorGroups) {
    const rows: SetupRow[] = [];
    for (const row of group.rows) {
      const setting = row.label();
      const cell = (index: number, column: SetupCell["column"], name: string): SetupCell[] => {
        const knob = row.knobs[index]!;
        const source = sources.get(knob);
        if (!source) return [];
        placed.add(knob);
        return [{ knob, name, help: row.help(), parts: row.parts[index] ?? row.parts[0]!, source, column }];
      };
      const add = (label: string, cells: SetupCell[]) => {
        if (cells.length === 1) rows.push({ label: cells[0]!.name, cells: [{ ...cells[0]!, column: "full" }] });
        else if (cells.length) rows.push({ label, cells });
      };
      if (row.knobs.length === 1) add(setting, cell(0, "full", setting));
      else if (row.knobs.length === 2) add(setting, [...cell(0, "front", AXLE_NAMES[0]!({ setting })), ...cell(1, "rear", AXLE_NAMES[1]!({ setting }))]);
      else for (const side of [0, 1]) add(SIDE_NAMES[side]!({ setting }), [...cell(side, "front", CORNER_NAMES[side]!({ setting })), ...cell(side + 2, "rear", CORNER_NAMES[side + 2]!({ setting }))]);
    }
    if (rows.length) groups.push({ title: group.title(), paired: rows.some((row) => row.cells.length > 1), rows });
  }
  const rest = sections.flatMap((section) => section.rows.map((row) => ({ section: section.title, row })));
  return {
    groups,
    /** Editable settings without a place on the car. */
    more: rest.filter(({ row }) => row.knob && !row.fixed && !placed.has(row.knob)),
    fixed: rest.filter(({ row }) => !row.knob || row.fixed),
  };
}

const trimmed = (value: number) => Number(value.toFixed(3)).toString();

/** Canonical value as the game shows it, without its unit. */
export function displayValue(row: SetupContentRow, value: unknown): string {
  return typeof value === "number" ? trimmed(value * (row.scale ?? 1)) : "";
}

export function displayWithUnit(row: SetupContentRow, value: unknown): string {
  return typeof value === "number" ? `${displayValue(row, value)}${row.unit ?? ""}` : "\u2014";
}

/** Drops the unit from formatted text, for places that show it elsewhere or have no room. */
export function withoutUnit(row: SetupContentRow, text: string): string {
  return row.unit && text.endsWith(row.unit) ? text.slice(0, -row.unit.length) : text;
}

/** The canonical value one step away, stopping at the limit ahead; undefined when there is no room left. A value already past a limit can only step back toward it. */
export function steppedValue(row: SetupContentRow, value: unknown, direction: 1 | -1): number | undefined {
  if (typeof value !== "number") return undefined;
  const scale = row.scale ?? 1;
  const shown = value * scale;
  const limit = direction === 1 ? row.max : row.min;
  const room = limit === undefined ? Infinity : (limit - shown) * direction;
  if (room < 1e-9) return undefined;
  return Number(((shown + direction * Math.min(room, row.step ?? 1)) / scale).toFixed(6));
}
