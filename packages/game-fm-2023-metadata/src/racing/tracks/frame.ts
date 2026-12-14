/**
 * Forza worlds are mirror images of the real circuits, but not all mirrored the same way round. Most mirror across Z;
 * Spa (530), Daytona (840, 841) and Brands Hatch (860, 861) mirror across X. Picking the axis per track keeps every
 * circuit within 90° of the same circuit in ACC, AC EVO, F1 25 and AMS2. The FM exporter in SpeedHQ/extractions
 * (`FM_X_MIRROR_ORDINALS`) writes track SVGs with the same table, so parsed telemetry and geometry stay in one frame.
 */
const X_MIRROR_ORDINALS: ReadonlySet<number> = new Set([530, 840, 841, 860, 861]);

export function fmMirrorsX(trackOrdinal: number | null): boolean {
  return trackOrdinal !== null && X_MIRROR_ORDINALS.has(trackOrdinal);
}
