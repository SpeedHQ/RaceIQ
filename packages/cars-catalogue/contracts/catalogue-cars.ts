export interface AccCatalogueCar {
  id: number;
  name: string;
  class: string;
  specs: { maxRpm: number; hp: number; weightKg: number; engine: string; drivetrain: string } | null;
}
export interface AcEvoCatalogueCar { id: string; name: string; class: string; imageModel: string | null }
export interface IRacingCatalogueCar {
  id: string; name: string; shortName?: string | null; path: string; category: string; imageUrl: string;
  hp?: number | null; weightLb?: number | null; hasHeadlights?: boolean | null;
  rainEnabled?: boolean | null; hasMultipleDryTireTypes?: boolean | null; searchTerms?: string | null;
}
export interface LMUCatalogueCar { id: string; name: string; class?: string; series?: string[]; manufacturer?: string; imageUrl?: string }

export interface F1CatalogueCar { id: string; name: string }
