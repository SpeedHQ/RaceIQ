/**
 * Expert track guides providing corner-by-corner racing knowledge.
 *
 * This module enriches AI analysis with track-specific context that cannot be
 * derived from telemetry alone: corner characteristics, ideal techniques,
 * common traps, and priority corners for lap time.
 *
 * The guide content itself lives in `packages/shared/data/tracks/guides/<slug>.json`, one
 * file per track, each carrying its own `sources` and `notes` (Driver61, Coach
 * Dave Academy, DIY Sim Studio, Track Titan, official F1 circuit guides,
 * Wikipedia for corner-name cross-reference). Where a corner's official/common
 * name could not be independently verified, entries use generic "Turn N"
 * labels rather than inventing a name; the per-file `notes` record tracks with
 * layout-verification caveats (e.g. Singapore, Las Vegas, Lusail).
 *
 * This module owns only *resolution*: name → guide, and guide → the labels the
 * rest of the app uses.
 *
 * Corner naming is owned by track meta (packages/shared/data/tracks/meta/<id>.json), not by
 * this file: entries anchor to official turn numbers and render under meta's
 * name for those turns. See `TrackGuideCornerFile.numbers` in packages/shared/racing/tracks/guide/types.ts.
 */

import { loadTrackFacts } from "@raceiq/shared/racing/tracks/storage/meta";
import { cornerNumbers } from "@raceiq/shared/racing/tracks/facts";
import { cornerPromptLabel } from "@raceiq/shared/racing/tracks/segment-label";
import type { LocaleCode } from "@raceiq/shared/platform/i18n/locales";
import { listTrackGuideSlugs, loadLocalizedTrackGuide, loadTrackGuide } from "@raceiq/shared/racing/tracks/guide/data";
import type { ResolvedTrackGuide, TrackGuideCornerFile, TrackGuideFile } from "@raceiq/shared/racing/tracks/guide/types";

function normalise(name: string): string {
  return name
    .toLowerCase()
    .replace(/[''`]/g, "")
    .replace(/[-–—_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Keywords that map a display track name to a guide ID.
 * Order matters — first match wins. More specific patterns go first.
 */
const TRACK_KEYWORDS: [string[], string][] = [
  [["mount panorama", "bathurst"], "mount-panorama"],
  [["brands hatch", "brand hatch"], "brands-hatch"],
  [["laguna seca", "weathertech"], "laguna-seca"],
  // Nordschleife must be checked before the generic Nürburgring GP match below,
  // since "nürburgring nordschleife" / "nürburgring 24h" both contain "nurburgring".
  [["nordschleife", "nurburgring 24", "nürburgring 24", "24h nurburgring", "24h nürburgring", "gesamtstrecke 24h"], "nordschleife"],
  [["nürburgring", "nurburgring", "nuerburgring"], "nurburgring"],
  [["spa", "francorchamps"], "spa"],
  [["silverstone"], "silverstone"],
  [["monza"], "monza"],
  [["suzuka"], "suzuka"],
  // Never bare "fuji": Forza's fantasy "Fujimi Kaido" contains it and has its
  // own guide below.
  [["fuji speedway", "fuji international"], "fuji"],
  [["imola", "enzo e dino"], "imola"],
  [["barcelona", "catalunya", "catalonia", "montmeló", "montmelo"], "catalunya"],
  [["zandvoort"], "zandvoort"],
  [["bahrain", "sakhir"], "sakhir"],
  [["jeddah"], "jeddah"],
  [["melbourne", "albert park"], "melbourne"],
  [["shanghai"], "shanghai"],
  // "Homestead-Miami Speedway" contains "miami", the street circuit.
  [["homestead"], "homestead"],
  [["miami"], "miami"],
  [["monaco", "monte carlo"], "monaco"],
  [["gilles villeneuve", "montreal"], "montreal"],
  [["red bull ring", "spielberg"], "spielberg"],
  [["hungaroring", "budapest"], "budapest"],
  [["baku"], "baku"],
  [["circuit of the americas", "cota", "austin"], "austin"],
  [["hermanos rodriguez", "hermanos rodríguez", "mexico city", "mexico"], "mexico-city"],
  [["interlagos", "jose carlos pace", "josé carlos pace", "sao paulo", "são paulo"], "interlagos"],
  [["yas marina", "abu dhabi"], "yas-marina"],
  [["paul ricard"], "paul-ricard"],
  [["misano"], "misano"],
  [["kyalami"], "kyalami"],
  [["donington"], "donington"],
  [["oulton park"], "oulton-park"],
  [["snetterton"], "snetterton"],
  [["watkins glen"], "watkins-glen"],
  [["marina bay", "singapore"], "singapore"],
  // Two venues whose names contain another circuit's. Neither has a guide.
  [["las vegas motor speedway"], "las-vegas-motor-speedway"],
  [["indianapolis raceway park"], "indianapolis-raceway-park"],
  [["las vegas"], "las-vegas"],
  [["lusail"], "lusail"],
  [["road america"], "road-america"],
  [["road atlanta"], "road-atlanta"],
  [["indianapolis", "brickyard"], "indianapolis"],
  [["daytona"], "daytona"],
  [["virginia international", "vir "], "vir"],
  [["mid ohio", "mid-ohio"], "mid-ohio"],
  [["sochi"], "sochi"],
  [["algarve", "portimao", "portimão"], "portimao"],
  [["zolder"], "zolder"],
  [["ricardo tormo", "valencia"], "valencia"],
  [["mugello"], "mugello"],
  [["sebring"], "sebring"],
  [["le mans", "sarthe"], "le-mans"],
  [["lime rock"], "lime-rock"],
  [["hockenheim"], "hockenheim"],
  [["maple valley"], "maple-valley"],
  [["fujimi"], "fujimi-kaido"],
  [["sunset peninsula"], "sunset-peninsula"],
  [["grand oak"], "grand-oak"],
  [["hakone"], "hakone"],
  [["eaglerock"], "eaglerock"],
  [["hanoi"], "hanoi"],
  [["madrid", "madring"], "madrid"],
];

/**
 * Layouts whose display name says they are not the venue's main circuit. Matched
 * before the slug, because games map some of these to the main circuit's slug.
 */
const LAYOUT_KEYWORDS: [RegExp, string][] = [
  [/bahrain endurance/, "bahrain-endurance"],
  [/bahrain outer/, "bahrain-outer"],
  [/bahrain paddock/, "bahrain-paddock"],
  [/cota national/, "austin-national"],
  [/fuji speedway classic/, "fuji-classic"],
  [/sarthe mulsanne/, "le-mans-mulsanne"],
  [/monza curva grande/, "monza-curva-grande"],
  [/paul ricard 1a v2 short/, "paul-ricard-1a-v2-short"],
  [/paul ricard 1a v2/, "paul-ricard-1a-v2"],
  [/paul ricard 1a/, "paul-ricard-1a"],
  [/paul ricard 3a/, "paul-ricard-3a"],
  [/paul ricard 3c/, "paul-ricard-3c"],
  [/lusail short/, "lusail-short"],
  [/sebring school/, "sebring-school"],
  [/silverstone international circuit/, "silverstone-international"],
  [/silverstone national/, "silverstone-national"],
];

/** Layouts without their own guide whose corners are the main circuit's. */
const LAYOUTS_SHARING_MAIN_GUIDE = new Map([
  ["paul-ricard-1c-v2", "paul-ricard"],
  ["watkins-glen-inner-loop", "watkins-glen"],
]);

/** Layouts a game maps to the main circuit's slug although they skip some of its corners, by guide corner key. */
const LAYOUTS_SKIPPING_CORNERS: [RegExp, string, readonly string[]][] = [
  [/^watkins glen international (gp|grand prix)$/, "watkins-glen", ["bus-stop-chicane"]],
];

interface GuideMatch {
  guide: TrackGuideFile;
  labels: Map<number, string>;
  skipped: readonly string[];
}

function withoutCorners(guide: TrackGuideFile, skipped: readonly string[]): TrackGuideFile {
  if (skipped.length === 0) return guide;
  return {
    ...guide,
    corners: guide.corners.filter(({ key }) => !skipped.includes(key)),
    priorityCorners: guide.priorityCorners.filter((key) => !skipped.includes(key)),
  };
}

function matchGuide(trackName: string, track?: GameTrack): GuideMatch | null {
  const match = findGuideAndLabels(trackName, track);
  if (!match) return null;
  const norm = normalise(trackName);
  const skipped = LAYOUTS_SKIPPING_CORNERS.find(([pattern, id]) => id === match.guide.id && pattern.test(norm))?.[2] ?? [];
  return { guide: withoutCorners(match.guide, skipped), labels: match.labels, skipped };
}

/** The guide of a layout with the corner labels of that layout; `guideId` differs when the layout borrows a guide. */
function guideForLayout(layout: string, gameId: string | undefined, guideId = layout): Pick<GuideMatch, "guide" | "labels"> | null {
  const guide = loadTrackGuide(guideId, gameId);
  return guide && { guide, labels: metaLabelsByTurn(layout, gameId) };
}

function findGuideAndLabels(trackName: string, track?: GameTrack): Pick<GuideMatch, "guide" | "labels"> | null {
  const norm = normalise(trackName);
  const layout = LAYOUT_KEYWORDS.find(([pattern]) => pattern.test(norm));
  if (layout) return guideForLayout(layout[1], track?.gameId);
  if (!track) {
    const guide = findGuide(trackName);
    return guide && { guide, labels: new Map() };
  }
  if (!track.slug) return null;
  return guideForLayout(track.slug, track.gameId, LAYOUTS_SHARING_MAIN_GUIDE.get(track.slug));
}

/** Look up a guide by track meta ID (e.g., "spa") or display name */
function findGuide(trackNameOrId: string): TrackGuideFile | null {
  const norm = normalise(trackNameOrId);

  // Direct ID match first
  const direct = loadTrackGuide(norm) ?? loadTrackGuide(trackNameOrId);
  if (direct) return direct;

  const venue = venueGuideId(norm);
  return venue ? loadTrackGuide(venue) : null;
}

function venueGuideId(normalisedName: string): string | undefined {
  return TRACK_KEYWORDS.find(([keywords]) => keywords.some((kw) => normalisedName.includes(kw)))?.[1];
}

/**
 * The game track a guide is for. Pass it whenever the track comes from a game:
 * its name alone does not say which layout it is, so a track without a slug
 * has no guide. Leave it out only to look up a name someone typed.
 */
interface GameTrack {
  /** Shared track slug (meta filename, e.g. "spa"). */
  slug: string | undefined;
  /** Selects the installed corner names and guides of that game. */
  gameId?: string;
}

/**
 * Map each official turn number to the label track meta uses for it, so a
 * guide entry anchored to [14, 15] at Monaco renders "Piscine (14-15)" — the
 * same string the track map and the prompt's corner whitelist use — rather
 * than the guide's own "Swimming Pool".
 *
 * Facts only: a corner's name, numbering and complex are properties of the
 * circuit, identical in every game; `gameId` only selects which installed copy.
 */
function metaLabelsByTurn(slug: string, gameId: string | undefined): Map<number, string> {
  const out = new Map<number, string>();
  const facts = loadTrackFacts(slug, gameId);
  if (!facts) return out;
  for (const corner of facts.corners) {
    const nums = cornerNumbers(corner);
    // Group-collapsed labels: every turn of a complex maps to the one label for
    // the whole complex, so a guide entry spanning it resolves (each member
    // carrying its own label would make `canonicalLabel` see a partial match and
    // fall back to the guide's own name).
    const members = corner.group ? facts.corners.filter((c) => c.group === corner.group) : [corner];
    const name = corner.group || corner.name;
    // Facts leave a turn the circuit doesn't name empty; `T3` / `T3-4` is the
    // token the rest of the app renders for it.
    const label = name ? cornerPromptLabel(name, members.flatMap(cornerNumbers)) : `T${nums.join("-")}`;
    for (const n of nums) out.set(n, label);
  }
  return out;
}

/**
 * Resolve one guide entry to the label the rest of the app uses for it.
 * Returns null when the entry's turns don't all belong to a single meta
 * segment — a partial match would mislabel, so the guide's own name is kept.
 */
function canonicalLabel(c: TrackGuideCornerFile, labels: Map<number, string>): string | null {
  if (!c.numbers?.length || labels.size === 0) return null;
  const hit = labels.get(c.numbers[0]);
  if (!hit) return null;
  return c.numbers.every((n) => labels.get(n) === hit) ? hit : null;
}

function groupCornersByLabel(corners: TrackGuideCornerFile[], labels: Map<number, string>): Map<string, TrackGuideCornerFile[]> {
  const byLabel = new Map<string, TrackGuideCornerFile[]>();
  for (const c of corners) {
    const label = canonicalLabel(c, labels) ?? c.name;
    const bucket = byLabel.get(label);
    if (bucket) bucket.push(c);
    else byLabel.set(label, [c]);
  }
  return byLabel;
}

/**
 * The same knowledge `buildTrackGuideContext` puts in the prompt, structured,
 * with its prose in `locale` when a translation ships. Labels stay English.
 *
 * Shares the label resolution and the merge rule with the prompt builder, so
 * what the Info page shows is what the coach was told — if these two could
 * drift, the page would be documenting a guide that doesn't exist.
 */
export function getTrackGuide(trackName: string, track?: GameTrack, locale: LocaleCode = "en"): ResolvedTrackGuide | null {
  const match = matchGuide(trackName, track);
  if (!match) return null;
  const { labels, skipped } = match;
  const base = loadTrackGuide(match.guide.id, track?.gameId) ?? match.guide;
  const { guide: localized, locale: guideLocale } = loadLocalizedTrackGuide(base, locale, track?.gameId);
  const guide = withoutCorners(localized, skipped);
  const isPriority = (c: TrackGuideCornerFile) => guide.priorityCorners.includes(c.key);
  const byLabel = groupCornersByLabel(guide.corners, labels);

  return {
    id: guide.id,
    locale: guideLocale,
    character: guide.character,
    corners: [...byLabel].map(([label, entries]) => ({
      label,
      type: entries.map((e) => e.type).join("; "),
      technique: entries.map((e) => e.technique).join(" "),
      trap: entries.map((e) => e.trap).join("; "),
      numbers: entries.flatMap((e) => e.numbers ?? []).sort((a, b) => a - b),
      priority: entries.some(isPriority),
    })),
  };
}

interface CurrentTrack extends GameTrack {
  name: string;
}

/** Whether a name means the current track, rather than another track or a named sibling layout. */
function namesCurrentTrack(requested: string, current: CurrentTrack): boolean {
  const norm = normalise(requested);
  const currentNames = [current.name, current.slug ?? ""].map(normalise);
  if (currentNames.some((name) => ` ${name} `.includes(` ${norm} `))) return true;
  const venue = venueGuideId(norm);
  return venue !== undefined
    && currentNames.some((name) => venueGuideId(name) === venue)
    && matchGuide(requested)?.guide.id === venue;
}

/**
 * Guide context for a track the model named. Venue names do not identify a
 * layout, so a name for the current venue resolves to the layout being driven.
 */
export function buildRequestedTrackGuideContext(requested: string, current?: CurrentTrack): string {
  return current && namesCurrentTrack(requested, current)
    ? buildTrackGuideContext(current.name, { slug: current.slug, gameId: current.gameId })
    : buildTrackGuideContext(requested);
}

/** The corner labels a guide will actually emit for this track. */
export function guideCornerLabels(trackName: string, track?: GameTrack): string[] {
  const match = matchGuide(trackName, track);
  if (!match) return [];
  const { guide, labels } = match;
  return [...new Set(guide.corners.map((c) => canonicalLabel(c, labels) ?? c.name))];
}

/**
 * Build a formatted track guide context block for AI prompts.
 * Returns empty string if no guide is available for the given track.
 *
 * A name lookup keeps the guide's own corner names, which may not match the
 * names the prompt elsewhere tells the model are the only legal ones.
 */
export function buildTrackGuideContext(trackName: string, track?: GameTrack): string {
  const match = matchGuide(trackName, track);
  if (!match) return "";

  const { guide, labels } = match;
  const labelFor = (c: TrackGuideCornerFile) => canonicalLabel(c, labels) ?? c.name;

  let out = "\n--- Expert Track Guide ---\n";
  out += `${guide.character}\n\n`;
  out += "Corner-by-corner knowledge (use this to assess whether the driver is using correct technique):\n";

  // A guide may split what meta treats as one segment (Monaco's Rascasse and
  // Antony Noghès are two entries here, one "Rascasse / Antony Noghès" segment
  // in meta). Emitting both would print the same label twice and read as two
  // corners — merge them into the one bullet that label describes.
  const byLabel = groupCornersByLabel(guide.corners, labels);

  for (const [label, entries] of byLabel) {
    const type = entries.map((e) => e.type).join("; ");
    const technique = entries.map((e) => e.technique).join(" ");
    const trap = entries.map((e) => e.trap).join("; ");
    out += `• ${label} [${type}]: ${technique}. TRAP: ${trap}\n`;
  }

  // priorityCorners reference guide corner keys (locale-independent); re-point
  // them at the same canonical labels so the two lists can't name the same
  // corner differently. Dedupe: two priority entries can merge onto one label,
  // as above.
  const priority = [
    ...new Set(
      guide.priorityCorners.map((key) => {
        const c = guide.corners.find((x) => x.key === key);
        return c ? labelFor(c) : key;
      }),
    ),
  ];

  out += `\nPriority corners (most impactful on lap time): ${priority.join(", ")}\n`;
  out += "Use this track knowledge to give context-aware coaching. If telemetry shows issues at a priority corner, weight it higher in your analysis.\n";

  return out;
}

/**
 * Returns the list of track IDs that have guides available.
 * Useful for UI indicators showing which tracks have expert knowledge.
 */
export function getAvailableTrackGuides(): string[] {
  return listTrackGuideSlugs();
}
