import { useEffect, useRef } from "react";
import { severityRangeColor } from "@raceiq/scene-3d/colors";
import { suspensionTravelBias } from "@raceiq/scene-3d/suspension";
import { getGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { syncCanvasSize } from "@raceiq/client-platform/canvas/canvas-size";
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";
import { m } from "@raceiq/client-platform/messages";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { Tooltip, TooltipContent, TooltipTrigger } from "@raceiq/client-ui/tooltip";

/** Suspension-compression display, not measured tire forces or weight transfer. */
export function WeightShiftRadar({
  frame,
  gameId,
  compact = false,
}: {
  frame: SemanticAnalysisFrame;
  gameId: Parameters<typeof getGame>[0];
  compact?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const size = 85;

  const suspension = frame.values["suspension.norm-suspension-travel"];
  const supported = resolveAnalysisTelemetry(getGame(gameId)).suspensionCompressionBias.source !== "unavailable";
  const rawTravelBalance = gameId === "ams2";
  const travelBias = rawTravelBalance ? suspensionTravelBias(frame.values["suspension.suspension-travel-m"] as unknown[] | undefined) : null;
  const semanticLoads = supported && Array.isArray(suspension) && suspension.length >= 4 && suspension.slice(0,4).every(value => typeof value === "number" && Number.isFinite(value))
    ? suspension.slice(0,4) as number[] : null;

  useEffect(() => {
    if (rawTravelBalance ? travelBias === null : !semanticLoads || semanticLoads.length < 4) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = getSemanticCanvasContext(canvas);
    if (!ctx) return;

    syncCanvasSize(canvas, size, size, window.devicePixelRatio || 1, false);
    ctx.setTransform(canvas.width / size, 0, 0, canvas.height / size, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const r = size / 2 - 6;

    // Background: car outline (rounded rect)
    ctx.strokeStyle = "color-mix(in srgb, var(--app-text-muted) 80%, transparent)";
    ctx.lineWidth = 1.5;
    const carW = r * 1.2;
    const carH = r * 1.6;
    const carX = cx - carW / 2;
    const carY = cy - carH / 2;
    ctx.beginPath();
    ctx.roundRect(carX, carY, carW, carH, 4);
    ctx.stroke();

    // Corner positions in canvas space: FL, FR, RL, RR
    const corners = [
      { x: carX + 4, y: carY + 6 }, // FL
      { x: carX + carW - 4, y: carY + 6 }, // FR
      { x: carX + 4, y: carY + carH - 6 }, // RL
      { x: carX + carW - 4, y: carY + carH - 6 }, // RR
    ];
    for (const c of corners) {
      ctx.beginPath();
      ctx.arc(c.x, c.y, 1.5, 0, Math.PI * 2);
      ctx.fillStyle = "color-mix(in srgb, var(--app-text-muted) 85%, transparent)";
      ctx.fill();
    }

    // Crosshairs
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.5, cy);
    ctx.lineTo(cx + r * 0.5, cy);
    ctx.moveTo(cx, cy - r * 0.6);
    ctx.lineTo(cx, cy + r * 0.6);
    ctx.strokeStyle = "color-mix(in srgb, var(--app-text-dim) 10%, transparent)";
    ctx.stroke();
    const loads = semanticLoads ?? [0,0,0,0];
    // Source-supported normalized shock compression; not measured tire forces.

    const totalLoad = loads[0] + loads[1] + loads[2] + loads[3];

    // Weighted centroid of the four corners, amplified from center
    const sensitivity = 3;
    let dotX = cx;
    let dotY = cy;
    if (totalLoad > 0.01) {
      let rawX = 0;
      let rawY = 0;
      for (let i = 0; i < 4; i++) {
        rawX += corners[i].x * loads[i];
        rawY += corners[i].y * loads[i];
      }
      rawX /= totalLoad;
      rawY /= totalLoad;
      // Amplify offset from center to increase sensitivity
      dotX = cx + (rawX - cx) * sensitivity;
      dotY = cy + (rawY - cy) * sensitivity;
      // Clamp to car outline bounds
      dotX = Math.max(carX + 4, Math.min(carX + carW - 4, dotX));
      dotY = Math.max(carY + 6, Math.min(carY + carH - 6, dotY));
    }

    if (rawTravelBalance && travelBias !== null) {
      dotX = Math.max(carX+4,Math.min(carX+carW-4,cx+travelBias.lateral*(carW/2-4)*sensitivity));
      dotY = Math.max(carY+6,Math.min(carY+carH-6,cy+travelBias.longitudinal*(carH/2-6)*sensitivity));
    }

    // Magnitude: how far from center (0 = even, 1 = fully loaded on one corner)
    const dx = dotX - cx;
    const dy = dotY - cy;
    const maxDist = Math.sqrt((carW / 2) ** 2 + (carH / 2) ** 2);
    const magnitude = Math.min(1, (Math.sqrt(dx * dx + dy * dy) / maxDist) * 2);
    const dotColor = severityRangeColor(magnitude, [0.3, 0.6, 0.85]);

    // Weight dot
    ctx.beginPath();
    ctx.arc(dotX, dotY, 4, 0, Math.PI * 2);
    ctx.fillStyle = dotColor;
    ctx.fill();

    // Subtle glow
    ctx.beginPath();
    ctx.arc(dotX, dotY, 7, 0, Math.PI * 2);
    ctx.globalAlpha = 0.15;
    ctx.fillStyle = dotColor;
    ctx.fill();
    ctx.globalAlpha = 1;
  }, [semanticLoads,rawTravelBalance,travelBias]);

  if (rawTravelBalance ? travelBias === null : !semanticLoads || semanticLoads.length < 4) {
    return null;
  }
  if (compact) return (
    <Tooltip>
      <TooltipTrigger
        render={<div tabIndex={0} className="rounded outline-none focus-visible:ring-2 focus-visible:ring-app-accent" />}
        aria-label={m.analyse_suspension_compression_bias()}
      >
        <canvas ref={canvasRef} style={{ width: size, height: size }} className="block rounded" />
      </TooltipTrigger>
      <TooltipContent role="tooltip">
        {m.analyse_suspension_compression_tooltip()}
      </TooltipContent>
    </Tooltip>
  );
  return (
    <div className="flex w-[85px] flex-col items-center gap-1" title={m.analyse_suspension_compression_tooltip()}>
      <canvas ref={canvasRef} style={{ width: size, height: size }} className="rounded" />
      <span className="w-full text-app-micro font-mono text-app-text-muted text-center leading-tight">
        {m.analyse_suspension_compression_bias()}
      </span>
    </div>
  );
}
