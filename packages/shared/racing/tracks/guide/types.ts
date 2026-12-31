import type { LocaleCode } from "../../../platform/i18n/locales";

/**
 * Shape of an expert track guide once resolved against track meta.
 *
 * Lives in shared/ because the client renders it on the track Info page while
 * the server builds it — the server module itself reads from disk, so the
 * client can't import it just for the type.
 */
interface ResolvedTrackGuideCorner {
  /** Meta's label for the corner ("Piscine (14-15)"), not the guide's own name. */
  label: string;
  type: string;
  technique: string;
  trap: string;
  /** Official turn numbers, when the entry is anchored. */
  numbers?: number[];
  /** One of the guide's priority corners for lap time. */
  priority: boolean;
}

export interface ResolvedTrackGuide {
  id: string;
  /** Language of the prose; "en" when the requested translation is unavailable. */
  locale: LocaleCode;
  character: string;
  corners: ResolvedTrackGuideCorner[];
}

/**
 * On-disk shape of packages/shared/data/tracks/guides/<slug>.json — the authored source the
 * Resolved* types above are built from.
 *
 * `character`, `type`, `technique` and `trap` are the prose that translations
 * in guides/<locale>/ replace. Corner names stay English in every language.
 */
export interface TrackGuideCornerFile {
  /**
   * Stable, locale-independent, unique within the file. The join key for
   * `priorityCorners` and for the translations in `guides/<locale>/`.
   *
   * Generated once from the English `name` and then committed — never re-derived
   * at runtime, or correcting `name` would silently break every join.
   */
  key: string;
  /** English label. Prose fallback when meta has no name for the turn. */
  name: string;
  /** Official turn numbers — the join key into packages/shared/data/tracks/meta/<slug>.json. */
  numbers?: number[];
  type: string;
  technique: string;
  trap: string;
}

export interface TrackGuideFile {
  /** Must equal the filename stem. */
  id: string;
  /** These files are the base locale by definition; see TrackGuideTranslationFile for the others. */
  locale: "en";
  character: string;
  corners: TrackGuideCornerFile[];
  /**
   * Corner *keys*, not names. Declaration order is meaningful — the prompt
   * prints it verbatim.
   */
  priorityCorners: string[];
  /** Provenance for the curated prose. Not shown to the model. */
  sources?: string;
  notes?: string;
}

/** On-disk shape of packages/shared/data/tracks/guides/<locale>/<slug>.json. */
export interface TrackGuideTranslationFile {
  /** Must equal the filename stem and the English guide's id. */
  id: string;
  /** Must equal the folder name. */
  locale: Exclude<LocaleCode, "en">;
  character: string;
  /** The English guide's corners in the same order, with `key`, `name` and `numbers` unchanged. */
  corners: TrackGuideCornerFile[];
}
