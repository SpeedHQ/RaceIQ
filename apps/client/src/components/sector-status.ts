import { m } from "@raceiq/client-platform/messages";

export type TrackSectorBounds = { s1End: number; s2End: number } | null;

type SectorStatus = "record" | "session-best" | "lost";

export const SECTOR_COLORS: Record<SectorStatus, string> = {
  record: "var(--lap-record)",
  "session-best": "var(--lap-pace-on-target)",
  lost: "var(--lap-pace-off-target)",
};

/** Drawn for a sector we have no status for — must not imply time was lost there. */
export const NEUTRAL_SECTOR_COLOR = "var(--app-text-dim)";

export function sectorLabel(status: SectorStatus): string {
  switch (status) {
    case "record":
      return m.recap_sector_record();
    case "session-best":
      return m.recap_sector_session_best();
    case "lost":
      return m.recap_sector_lost();
  }
}

/** Lap fractions where each sector starts, or null when the layout does not match the sector count. */
export function resolveSectorStarts(count: number, sourceStarts: number[] | null | undefined, bounds: TrackSectorBounds | undefined): number[] | null {
  if (sourceStarts?.length === count) return sourceStarts;
  return count === 3 && bounds ? [0, bounds.s1End, bounds.s2End] : null;
}
