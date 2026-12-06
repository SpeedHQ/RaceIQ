import type { TuneCategory } from "@raceiq/shared/racing/tuning/types";


export const CATEGORY_COLORS: Record<string, string> = {
  circuit: "bg-(--tune-category-circuit)/20 text-(--tune-category-circuit)",
  wet: "bg-(--tune-category-wet)/20 text-(--tune-category-wet)",
  "low-drag": "bg-(--tune-category-low-drag)/20 text-(--tune-category-low-drag)",
  stable: "bg-(--tune-category-stable)/20 text-(--tune-category-stable)",
  "track-specific": "bg-(--tune-category-track-specific)/20 text-(--tune-category-track-specific)",
};

export const ALL_CATEGORIES: TuneCategory[] = ["circuit", "wet", "low-drag", "stable", "track-specific"];
