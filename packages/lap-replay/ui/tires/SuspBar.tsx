import { suspColor } from "@raceiq/scene-3d/colors";

/** Standard 0–100% suspension bar. */
function SuspBarStandard({ norm, thresholds }: { norm: number; thresholds: readonly number[] }) {
  const pct = Math.min(norm * 100, 100);
  return (
    <div className="flex flex-col items-center gap-0.5">
      <div className="w-4 h-16 bg-app-surface-alt/80 border border-app-border/50 rounded-sm overflow-hidden relative">
        <div className="absolute top-0 w-full rounded-sm" style={{ backgroundColor: suspColor(norm, thresholds), height: `${pct}%` }} />
      </div>
      <span className="text-app-caption font-mono text-app-text-muted tabular-nums w-7 text-center">{pct.toFixed(0)}%</span>
    </div>
  );
}

/**
 * Centered mm suspension bar for AC Evo.
 * norm is encoded as 0.5 = rest, >0.5 = compression, <0.5 = extension.
 * mmTravel is raw signed mm (positive = compressed, negative = extended).
 * calibrated: thresholds sit around the corner's own parked height, so both fills are colored on the norm scale.
 */
function SuspBarCentered({ norm, thresholds, mmTravel, calibrated }: { norm: number; thresholds: readonly number[]; mmTravel: number; calibrated: boolean }) {
  const compressedFrac = norm > 0.5 ? Math.min((norm - 0.5) * 2, 1) : 0;
  const extendedFrac = norm < 0.5 ? Math.min((0.5 - norm) * 2, 1) : 0;
  const compressionColor = suspColor(calibrated ? norm : compressedFrac, thresholds);
  const extensionColor = calibrated ? suspColor(norm, thresholds) : "var(--operating-cold)";
  const mmRounded = Math.round(mmTravel);
  const label = mmRounded >= 0 ? `+${mmRounded}` : `${mmRounded}`;
  return (
    <div className="flex flex-col items-center gap-0.5">
      <div className="w-4 h-16 bg-app-surface-alt/80 border border-app-border/50 rounded-sm overflow-hidden relative">
        {/* Rest-position centre line */}
        <div className="absolute top-1/2 w-full h-px bg-app-text-dim z-10" />
        {/* Compression fill — upward from centre */}
        {compressedFrac > 0 && <div className="absolute w-full" style={{ backgroundColor: compressionColor, bottom: "50%", height: `${compressedFrac * 50}%` }} />}
        {/* Extension fill — downward from centre */}
        {extendedFrac > 0 && <div className="absolute w-full opacity-70" style={{ backgroundColor: extensionColor, top: "50%", height: `${extendedFrac * 50}%` }} />}
      </div>
      <span className="text-app-caption font-mono text-app-text-muted tabular-nums w-7 text-center">{label}</span>
    </div>
  );
}
/** Raw shock deflection scaled by the game's shared travel range; the label stays in absolute millimetres. */
function SuspBarAbsolute({ norm, thresholds, mmTravel }: { norm: number; thresholds: readonly number[]; mmTravel: number }) {
  return (
    <div className="flex flex-col items-center gap-0.5">
      <div className="w-4 h-16 bg-app-surface-alt/80 border border-app-border/50 rounded-sm overflow-hidden relative">
        <div className="absolute top-0 w-full rounded-sm" style={{ backgroundColor: suspColor(norm, thresholds), height: `${Math.min(norm * 100, 100)}%` }} />
      </div>
      <span className="text-app-caption font-mono text-app-text-muted tabular-nums w-10 text-center">{Math.round(mmTravel)}mm</span>
    </div>
  );
}
export function SuspBar({ norm, thresholds, mmTravel, mmMode = "centered", calibrated = false }: { norm: number; thresholds: readonly number[]; mmTravel?: number; mmMode?: "centered" | "absolute"; calibrated?: boolean }) {
  if (mmTravel !== undefined) {
    return mmMode === "absolute" ? <SuspBarAbsolute norm={norm} thresholds={thresholds} mmTravel={mmTravel} /> : <SuspBarCentered norm={norm} thresholds={thresholds} mmTravel={mmTravel} calibrated={calibrated} />;
  }
  return <SuspBarStandard norm={norm} thresholds={thresholds} />;
}
