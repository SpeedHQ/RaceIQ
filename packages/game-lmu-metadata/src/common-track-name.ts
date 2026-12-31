const COMMON_TRACK_BY_PREFIX: Record<string, string> = {
  bahrainwec_: "sakhir",
  barcelona_: "catalunya-no-chicane",
  cotawec_: "austin",
  daytona_: "daytona",
  imolawec_: "imola",
  interlagos_: "interlagos",
  lagunaseca_: "laguna-seca",
  lemans_: "le-mans",
  monza_: "monza",
  paulricard_: "paul-ricard",
  portimaowec_: "portimao",
  qatar_: "lusail",
  sebring_: "sebring",
  fujiwec_: "fuji",
  silverstone_: "silverstone",
  spa_: "spa",
};

/**
 * Layouts that share a venue prefix but not the common track's corners.
 * Using the venue's track would draw Grand Prix segments, guides and lap
 * origins onto a different circuit.
 */
const COMMON_TRACK_BY_LAYOUT: Record<string, string> = {
  "bahrainwec_2023/bahrainwec_endce": "bahrain-endurance",
  "bahrainwec_2023/bahrainwec_outer": "bahrain-outer",
  "bahrainwec_2023/bahrainwec_paddock": "bahrain-paddock",
  "cotawec_2024/cotawec_national": "austin-national",
  "paulricard_2025/paulricard1a-v2-short": "paul-ricard-1a-v2-short",
  "paulricard_2025/paulricard3a": "paul-ricard-3a",
  "qatar_2024/qatarwec_short": "lusail-short",
  "sebring_2023/sebringwec_school": "sebring-school",
  "silverstone_2025/silverstone_international": "silverstone-s2",
  "silverstone_2025/silverstone_national": "silverstone-s",
};

/** Slug of the shared corner names and guide an LMU layout uses. */
export function lmuCommonTrackName(id: string): string | undefined {
  const layout = COMMON_TRACK_BY_LAYOUT[id];
  if (layout) return layout;
  const prefix = Object.keys(COMMON_TRACK_BY_PREFIX).find((candidate) => id.startsWith(candidate));
  return prefix ? COMMON_TRACK_BY_PREFIX[prefix] : undefined;
}
