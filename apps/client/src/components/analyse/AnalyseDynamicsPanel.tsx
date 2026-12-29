import { getGame } from "@raceiq/shared/games/registry"
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities"
import { resolveBalance, resolveGripDemand, resolveWheelMetric, resolveWheelStates } from "@raceiq/analysis-core/racing/analysis/metric-values";
import { Info } from "lucide-react";
import type { AnalysisTelemetryMetric } from "@raceiq/shared/games/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { severityRangeColor, signedBalanceColor } from "@raceiq/scene-3d/colors";
import { balanceColor, frictionUtilColor, resolveTireStatuses, slipRatioColor, tireTempLabel } from "@raceiq/scene-3d/vehicle-dynamics";
import { m } from "@raceiq/client-platform/messages";
import { WheelTable } from "./WheelTable";
import { semanticNumber, semanticWheelNumbers, type SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { Button } from "@raceiq/client-ui/button";
import { colored, hasReading, hasSurfaceAndInnerTemperatures, isPitSnapshot, metricReadings, NO_READINGS, readingCell, UNAVAILABLE, valueBinding, wheelRow, type WheelReadings } from "./wheel-cells";

const reportedNumber = (frame: SemanticAnalysisFrame, id: Parameters<typeof semanticNumber>[1]): number | null =>
  frame.states[id] === "missing" ? null : semanticNumber(frame, id);
const reportedWheelNumbers = (frame: SemanticAnalysisFrame, id: Parameters<typeof semanticWheelNumbers>[1]): WheelReadings =>
  frame.states[id] === "missing" ? NO_READINGS : semanticWheelNumbers(frame, id);
const isWheelFlagSet = (frame: SemanticAnalysisFrame, id: string, index: number): boolean => {
  const value = frame.values[id];
  return Array.isArray(value) ? value[index] === true || value[index] === 1 : false;
};

const isUnsetOr = (value: string | undefined, expected: string) => value === undefined || value === expected;

interface Props {
  frame: SemanticAnalysisFrame;
  gameId: GameId;
  units: ReturnType<typeof useUnits>;
  estimatedSlipAngles?: WheelReadings;
  angleDisclosure?: string;
}
interface TableProps extends Props {
  analysis: ReturnType<typeof resolveAnalysisTelemetry>;
}
type Balance = NonNullable<ReturnType<typeof resolveBalance>>;

const TOOLTIP_CLASS = "pointer-events-none absolute top-full left-0 z-50 mt-2 hidden w-[min(320px,calc(100vw-2rem))] rounded border border-app-border-input bg-app-surface-alt px-2.5 py-2 text-app-caption text-app-text-secondary normal-case tracking-normal group-hover:block group-focus-within:block";
const BALANCE_NAMES = { neutral: "Neutral", understeer: "Understeer", oversteer: "Oversteer" } as const;
const BALANCE_MESSAGES = { neutral: m.dynamics_state_neutral, understeer: m.dynamics_state_understeer, oversteer: m.dynamics_state_oversteer } as const;

// AMS2 reports none of these channels itself, so its replays derive them from recorded motion.
const AMS2_TRACTION: AnalysisTelemetryMetric = {
  source: "derived",
  confidence: "exact",
  display: "per-wheel",
  binding: { kind: "derived", derivation: "traction-v1", requires: ["motion.speed", "inputs.steer", "tires.wheel-rotation-speed"] },
};
const AMS2_GRIP: AnalysisTelemetryMetric = {
  source: "derived",
  confidence: "high",
  display: "per-wheel",
  binding: { kind: "derived", derivation: "friction-circle-v1", requires: ["motion.speed", "tires.wheel-rotation-speed", "tires.tire-slip-angle"] },
};
const ams2Balance = (hasSlipAngles: boolean): AnalysisTelemetryMetric => ({
  source: "derived",
  confidence: "high",
  binding: {
    kind: "derived",
    derivation: "physical-balance-v1",
    requires: ["motion.speed", "motion.acceleration-x", ...(hasSlipAngles ? ["tires.tire-slip-angle" as const] : [])],
  },
});

export function AnalyseDynamicsPanel(props: Props) {
  const { frame, gameId, estimatedSlipAngles } = props;
  const analysis = resolveAnalysisTelemetry(getGame(gameId));
  return <div className="text-app-compact font-mono space-y-1.5 mb-3">
    <BalanceRow balance={resolvePanelBalance(frame, gameId, analysis.balance, estimatedSlipAngles)} />
    <BrakeBiasRow frame={frame} gameId={gameId} />
    {gameId === "lmu" && <BrakeMigrationRow frame={frame} />}
    <TireConditionTable {...props} analysis={analysis} />
    <SlipTable {...props} analysis={analysis} />
  </div>;
}

function withSlipAngles(frame: SemanticAnalysisFrame, slipAngles: WheelReadings): SemanticAnalysisFrame {
  return { ...frame, values: { ...frame.values, "tires.tire-slip-angle": slipAngles } };
}

function resolvePanelBalance(frame: SemanticAnalysisFrame, gameId: GameId, metric: AnalysisTelemetryMetric, estimatedSlipAngles: WheelReadings | undefined) {
  if (gameId !== "ams2") return resolveBalance(frame, metric);
  if (!estimatedSlipAngles) return resolveBalance(frame, ams2Balance(false));
  const estimatedFrame = withSlipAngles(frame, estimatedSlipAngles);
  if (!estimatedSlipAngles.every((angle) => angle != null && Number.isFinite(angle))) return resolveBalance(estimatedFrame, ams2Balance(false));
  return resolveBalance({ ...estimatedFrame, states: { ...frame.states, "tires.tire-slip-angle": "ok" } }, ams2Balance(true));
}

function resolvePanelGrip(frame: SemanticAnalysisFrame, gameId: GameId, metric: AnalysisTelemetryMetric, estimatedSlipAngles: WheelReadings | undefined) {
  if (gameId !== "ams2" || !estimatedSlipAngles) return resolveGripDemand(frame, metric);
  return resolveGripDemand(withSlipAngles(frame, estimatedSlipAngles), AMS2_GRIP);
}

function BalanceRow({ balance }: { balance: Balance | null }) {
  return <div className="flex justify-between"><Button variant="plain" size="content" type="button" className="group relative flex items-center gap-1 text-app-text-muted outline-none focus-visible:ring-2 focus-visible:ring-app-accent" aria-label={`${m.label_balance()}: Balance tooltip`}>{m.label_balance()} {balance && <><Info className="size-3 cursor-help text-app-text-dim" aria-hidden="true" /><BalanceTooltip balance={balance} /></>}</Button><span className="tabular-nums text-app-text-dim">{balance ? <span style={{ color: balanceColor(balance.state) }}>{BALANCE_NAMES[balance.state]}(<SignedAmount value={balance.balance} />)</span> : "—"}</span></div>;
}

function SignedAmount({ value }: { value: number }) {
  return <>{value > 0 ? "+" : ""}{value.toFixed(2)}</>;
}

function BalanceTooltip({ balance }: { balance: Balance }) {
  const { slipAvailable } = balance;
  const agreement = signalAgreement(balance);
  const color = balanceColor(balance.state);
  return (
    <span role="tooltip" className={TOOLTIP_CLASS}>
      <span className="block mb-1">{slipAvailable ? m.analyse_dynamics_explanation() : m.analyse_dynamics_explanation_yaw()}</span>
      <span className="block mb-2 text-app-text-dim">{slipAvailable ? m.analyse_dynamics_understeer() : m.analyse_dynamics_oversteer()}<br />{m.analyse_dynamics_gated()}</span>
      <svg viewBox="0 0 200 132" className="!w-full !h-auto" aria-hidden="true">
        <BalanceSignal
          label={m.analyse_dynamics_slip_delta()}
          value={balance.uSlip}
          y={16}
          description={slipAvailable ? `F ${balance.frontSlipDeg.toFixed(1)}° / R ${balance.rearSlipDeg.toFixed(1)}°` : m.analyse_unavailable_short()}
          opacity={slipAvailable ? 1 : 0.35}
        />
        <BalanceSignal
          label={m.analyse_yaw()}
          value={balance.uYaw}
          y={40}
          description={`err ${balance.yawError > 0 ? "+" : ""}${balance.yawError.toFixed(2)} r/s (path ${balance.yawRatePath.toFixed(2)})`}
          opacity={Math.min(1, balance.yawRatePath / 0.15)}
        />
        <text x="100" y="70" textAnchor="middle" fill={agreement.color} fontSize="7" fontWeight="var(--font-weight-semibold)">{agreement.text}</text>
        <text x="0" y="80" fill="currentColor" opacity="0.5" fontSize="6.5">{m.analyse_combined()}</text>
        <BalanceZones y={82} opacity="0.18" />
        <circle cx={balanceBarX(balance.balance)} cy="87" r="4" fill={color} stroke="var(--app-surface)" strokeWidth="1" />
        <text x="0" y="124" fill="currentColor" fontSize="7" fontWeight="var(--font-weight-semibold)"> {m.analyse_decision()} — <tspan fill={color}>{BALANCE_MESSAGES[balance.state]()} (<SignedAmount value={balance.balance} />)</tspan></text>
      </svg>
    </span>
  );
}

function signalAgreement({ slipAvailable, signalsAgree }: Balance): { text: string; color: string } {
  if (!slipAvailable) return { text: m.analyse_dynamics_yaw_only(), color: "var(--status-warning)" };
  if (!signalsAgree) return { text: m.analyse_dynamics_conflict(), color: "var(--status-warning)" };
  return { text: m.analyse_dynamics_signals_agree(), color: "var(--status-success)" };
}

const balanceBarX = (value: number) => Math.max(2, Math.min(198, 100 + Math.max(-1, Math.min(1, value)) * 98));

function BalanceSignal({ label, value, y, description, opacity }: { label: string; value: number; y: number; description: string; opacity: number }) {
  return (
    <g opacity={opacity}>
      <text x="0" y={y - 4} fill="currentColor" opacity="0.5" fontSize="6.5">
        {label}
      </text>
      <BalanceZones y={y} opacity="0.12" />
      <line x1="100" y1={y} x2="100" y2={y + 10} stroke="currentColor" opacity="0.2" />
      <circle cx={balanceBarX(value)} cy={y + 5} r="4" fill={signedBalanceColor(value, 0.05)} stroke="var(--app-surface)" strokeWidth="1" />
      <text x="0" y={y + 20} fill="currentColor" opacity="0.35" fontSize="6">
        {description}
      </text>
    </g>
  );
}

function BalanceZones({ y, opacity }: { y: number; opacity: string }) {
  const left = balanceBarX(-0.3);
  const right = balanceBarX(0.3);
  return <>
    <rect x="0" y={y} width="200" height="10" rx="1" fill="currentColor" opacity="0.06" />
    <rect x="0" y={y} width={left} height="10" fill="var(--balance-negative)" opacity={opacity} />
    <rect x={left} y={y} width={right - left} height="10" fill="var(--balance-neutral)" opacity={opacity} />
    <rect x={right} y={y} width={200 - right} height="10" fill="var(--balance-positive)" opacity={opacity} />
  </>;
}

function BrakeBiasRow({ frame, gameId }: Pick<Props, "frame" | "gameId">) {
  const brakeBias = reportedNumber(frame, "brakes.brake-bias");
  return <div className="flex justify-between"><span className="text-app-text-muted">{m.analyse_brake_bias()}</span><span className="tabular-nums text-app-text">{readingCell(brakeBias, (bias) => `${(gameId === "f1-2025" ? bias : bias * 100).toFixed(1)}%`)}</span></div>;
}

function BrakeMigrationRow({ frame }: Pick<Props, "frame">) {
  const current = isUnsetOr(frame.states["diagnostics.migration"], "ok") && isUnsetOr(frame.freshness["diagnostics.migration"], "fresh");
  const migration = current ? semanticNumber(frame, "diagnostics.migration") : null;
  return <div className="flex justify-between gap-2"><span className="text-app-text-muted">{m.lmu_channel_diagnostics_migration()}</span><span className="tabular-nums text-app-text">{readingCell(migration, (value) => value.toFixed(0))}</span></div>;
}

function TireConditionTable({ frame, gameId, units, estimatedSlipAngles, analysis }: TableProps) {
  const grip = resolvePanelGrip(frame, gameId, analysis.gripDemand, estimatedSlipAngles);
  const statuses = resolveTireStatuses(frame, analysis, estimatedSlipAngles);
  return <WheelTable rows={[
    wheelRow(m.analyse_dynamics_grip_ask(), (index) => readingCell(grip[index], (value) => colored(`${(value * 100).toFixed(0)}%`, frictionUtilColor(value)))),
    wheelRow(m.analyse_dynamics_traction(), (index) => {
      const status = statuses[index];
      return status ? colored(status.label, status.color) : UNAVAILABLE;
    }),
    ...temperatureRows(frame, analysis.tireTemperature, units),
    ...(hasPerWheelSurface(analysis.surface) ? [surfaceRow(frame)] : []),
  ]} />;
}

function temperatureRows(frame: SemanticAnalysisFrame, metric: AnalysisTelemetryMetric, units: Props["units"]) {
  const main = metricReadings(frame, metric);
  const core = reportedWheelNumbers(frame, "tire.temperature.core");
  const carcass = reportedWheelNumbers(frame, "tire.temperature.carcass.representative");
  const hasSurfaceAndInner = hasSurfaceAndInnerTemperatures(metric, main, core, carcass);
  const singleLabel = isPitSnapshot(metric) ? m.analyse_wheels_pit_temp() : m.analyse_dynamics_temp();
  const row = (label: string, readings: WheelReadings) => wheelRow(label, (index) => readingCell(readings[index], (value) => {
    const status = tireTempLabel(value, units.thresholds);
    return colored(status.label, status.color);
  }));
  return [
    row(hasSurfaceAndInner ? m.label_surface() : singleLabel, main),
    ...(hasReading(carcass) ? [row(m.label_carcass(), carcass)] : []),
    ...(hasReading(core) && hasSurfaceAndInner ? [row(m.label_core(), core)] : []),
  ];
}

const hasPerWheelSurface = (metric: AnalysisTelemetryMetric) => metric.source !== "unavailable" && metric.binding?.kind === "group";

function surfaceRow(frame: SemanticAnalysisFrame) {
  const puddleDepth = reportedWheelNumbers(frame, "tires.wheel-in-puddle-depth");
  return wheelRow(m.analyse_dynamics_surface(), (index) => {
    if (isWheelFlagSet(frame, "tires.wheel-on-rumble-strip", index)) return colored(m.analyse_dynamics_curb(), "var(--surface-curb)");
    const depth = puddleDepth[index] ?? 0;
    return depth > 0 ? colored(`${m.analyse_dynamics_wet()} ${(depth * 100).toFixed(0)}%`, "var(--surface-wet)") : UNAVAILABLE;
  });
}

function SlipTable({ frame, gameId, estimatedSlipAngles, angleDisclosure, analysis }: TableProps) {
  const speedMps = reportedNumber(frame, "motion.speed") ?? 0;
  const slipRatios = resolveSlipRatios(frame, gameId, analysis);
  const slipAngles = estimatedSlipAngles ?? resolveSlipAngles(frame, analysis.slipAngle);
  const ratioLabel = gameId === "ams2" ? estimatedLabel(m.analyse_dynamics_ratio(), AMS2_RATIO_NOTE, true) : m.analyse_dynamics_ratio();
  const angleLabel = estimatedSlipAngles
    ? estimatedLabel(m.analyse_dynamics_angle(), `${AMS2_ANGLE_NOTE}${angleDisclosure ? ` ${angleDisclosure}` : ""}`)
    : m.analyse_dynamics_angle();
  return <WheelTable title={<span className="flex items-center gap-1">{m.label_slip()}<Info className="size-3 text-app-text-dim cursor-help" aria-hidden="true" /></span>} borderTop rows={[
    wheelRow(ratioLabel, (index) => readingCell(slipRatios[index], (ratio) => colored(`${(ratio * 100).toFixed(0)}%`, slipRatioColor(ratio)))),
    wheelRow(angleLabel, (index) => readingCell(slipAngles[index], (angle) => colored(`${(angle * 180 / Math.PI).toFixed(1)}°`, slipAngleColor(angle, speedMps)))),
  ]} />;
}

function resolveSlipAngles(frame: SemanticAnalysisFrame, metric: AnalysisTelemetryMetric): WheelReadings {
  const binding = valueBinding(metric);
  return binding && frame.states[binding.semanticId] !== "missing" ? resolveWheelMetric(frame, binding) : NO_READINGS;
}

function resolveSlipRatios(frame: SemanticAnalysisFrame, gameId: GameId, analysis: TableProps["analysis"]): readonly (number | null)[] {
  if (gameId !== "ams2" && (analysis.slipRatio.source === "unavailable" || !reportsSlipRatio(frame))) return NO_READINGS;
  const states = resolveWheelStates(frame, gameId === "ams2" ? AMS2_TRACTION : analysis.traction);
  return states.map((state) => state?.slipRatio ?? null);
}

function reportsSlipRatio(frame: SemanticAnalysisFrame): boolean {
  const ratios = frame.values["tires.tire-slip-ratio"];
  return Array.isArray(ratios)
    && ratios.length >= 4
    && ratios.slice(0, 4).every((value) => typeof value === "number" && Number.isFinite(value))
    && isUnsetOr(frame.states["tires.tire-slip-ratio"], "ok");
}

function slipAngleColor(angle: number, speedMps: number): string {
  const speedFactor = Math.max(0.3, Math.min(1, (speedMps * 2.23694) / 80));
  return severityRangeColor(Math.abs((angle * 180) / Math.PI), [4 / speedFactor, 8 / speedFactor, 14 / speedFactor]);
}

const AMS2_RATIO_NOTE = "AMS2 does not output tire slip ratio. Estimated from recorded wheel rotation and vehicle speed: (wheel speed − vehicle speed) / max(wheel speed, vehicle speed, 0.1 m/s). Wheel speed is rotation × tire radius. When tire radius is unavailable, it is inferred from vehicle speed and the two slowest wheels, with a 0.33 m fallback at low speed or rotation. Positive means wheelspin; negative means braking slip. This is an estimate, not a direct tire measurement.";
const AMS2_ANGLE_NOTE = "AMS2 does not output this channel. This estimate is calculated from recorded position/yaw history, steering input, and estimated wheel geometry.";

function estimatedLabel(label: string, note: string, focusable = false) {
  return <span className="group relative" tabIndex={focusable ? 0 : undefined}>
    {label} <Info className="size-3 inline-block align-[-1px] text-status-warning cursor-help" aria-hidden="true" />
    <span role="tooltip" className={TOOLTIP_CLASS}>{note}</span>
  </span>;
}
