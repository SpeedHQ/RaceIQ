const compoundMessages = {
  default: "strategy_compound_default",
  soft: "strategy_compound_soft",
  medium: "strategy_compound_medium",
  hard: "strategy_compound_hard",
  inter: "strategy_compound_inter",
  intermediate: "strategy_compound_inter",
  wet: "strategy_compound_wet",
  wet_compound: "strategy_compound_wet",
  dry: "strategy_compound_dry",
  dry_compound: "strategy_compound_dry",
  stock: "strategy_compound_stock",
  street: "strategy_compound_street",
  sport: "strategy_compound_sport",
  drag: "strategy_compound_drag",
} as const;

type CompoundMessage = (typeof compoundMessages)[keyof typeof compoundMessages];
type CompoundLabelMessages = Record<"strategy_unknown" | CompoundMessage, () => string>;

const messageByCompound: Partial<Record<string, CompoundMessage>> = compoundMessages;

/** Localized compound name; unrecognized native names are game-facing text and shown as reported. */
export function compoundLabel(compound: string | null, m: CompoundLabelMessages): string {
  if (compound == null || compound.trim() === "") return m.strategy_unknown();
  const key = messageByCompound[compound.trim().toLowerCase()];
  return key ? m[key]() : compound;
}
