/**
 * Early catalog rows (ids 0-60) use model slugs that differ from the installed
 * car folder names the extracted thumbnails are named after. Maps those slugs to
 * the folder of the same car; slugs without an installed car have no image.
 */
const LEGACY_MODEL_TO_FOLDER: Readonly<Record<string, string>> = {
  abarth_695: "abarth_695_biposto",
  audi_r8_lms_evo2: "audi_r8_lms_gt3_evo_2",
  bmw_m4_gt3_evo: "bmw_m4_gt3",
  lotus_emira_v6: "lotus_emira",
  porsche_911_gt3_cup_992: "porsche_992_gt3_cup",
  porsche_911_gt3_rs: "porsche_992_gt3_rs",
};

/** Image file stem (under `images/cars/ac-evo-<stem>.png`) for a catalog car model slug. */
export function acEvoCarImageModel(model: string): string {
  return LEGACY_MODEL_TO_FOLDER[model] ?? model;
}
