import { useId } from "react";
import type { TireTemperatureReading } from "@raceiq/scene-3d/tire-temperature-profile"
import { brakeTempColor, tireTempColor, type TireState } from "@raceiq/scene-3d/vehicle-dynamics";
import { m } from "@raceiq/client-platform/messages";

type TemperatureKind = TireTemperatureReading["kind"];
type CarcassBands = readonly [number | null, number | null, number | null];
type OuterSide = "left" | "right";
type Traction = "grip" | "lockup" | "spin" | "idle";
interface TemperatureScale {
  thresholds: { cold: number; warm: number; hot: number };
  tempFn: (f: number) => number;
  tempUnit: string;
}

// Tire dimensions in SVG units
const TIRE_WIDTH = 34 * 1.2;
const CORE_WIDTH = 22 * 1.2;
const TIRE_HEIGHT = 60;
const TIRE_CENTER_Y = 55;
const TREAD_TOP_Y = TIRE_CENTER_Y - TIRE_HEIGHT / 2;
const TREAD_BOTTOM_Y = TIRE_CENTER_Y + TIRE_HEIGHT / 2 - 6;
const READINGS_Y = 93;

const temperatureLabels: Partial<Record<TemperatureKind, () => string>> = {
  inner: () => m.label_inner(),
  middle: () => m.label_middle(),
  outer: () => m.label_outer(),
  core: () => m.label_core(),
  carcass: () => m.label_carcass(),
};

function temperatureColor(value: number | null | undefined, thresholds: TemperatureScale["thresholds"]): string {
  return value == null ? "var(--status-unavailable)" : tireTempColor(value, thresholds);
}

function temperatureText(value: number | null, { tempFn, tempUnit }: TemperatureScale, unavailable = "—"): string {
  return value == null ? unavailable : `${tempFn(value).toFixed(0)}°${tempUnit}`;
}

function healthText(wear: number, available: boolean, unavailable = "—"): string {
  return available ? `${((1 - Math.max(0, Math.min(1, wear))) * 100).toFixed(0)}%` : unavailable;
}

/** Names every reading of a wheel, because a screen reader skips the text inside the drawing. */
function wheelDescription(label: string, readings: TireTemperatureReading[], scale: TemperatureScale, { brakeTemp, health, pressure }: { brakeTemp?: number; health?: string; pressure?: string }): string {
  const parts = readings.map(({ kind, value }) => `${kind}: ${temperatureText(value, scale, m.analyse_unavailable())}`);
  if (brakeTemp != null) parts.push(`${m.wheel_brake_short()}: ${temperatureText(brakeTemp, scale)}`);
  if (health) parts.push(health);
  if (pressure) parts.push(`${m.analyse_wheels_pressure()}: ${pressure}`);
  return `${label} ${parts.join(", ")}`;
}

function firstReading(readings: TireTemperatureReading[], ...kinds: TemperatureKind[]): number | null {
  return readings.find(({ kind }) => kinds.includes(kind))?.value ?? null;
}

/** The temperature that colors the whole tire when surface or carcass is all there is. */
function wholeTireTemperature(surface: number | null, carcass: number | null, core: number | null, hasCarcassBands: boolean): number | null {
  if (surface == null) return carcass;
  return core == null && carcass == null && !hasCarcassBands ? surface : null;
}

function groupTemperatures(readings: TireTemperatureReading[], carcassBands: CarcassBands) {
  const surface = firstReading(readings, "surface") ?? firstReading(readings, "middle") ?? firstReading(readings, "inner", "outer");
  const carcass = firstReading(readings, "carcass");
  const core = firstReading(readings, "core");
  const surfaceBands = readings.filter(({ kind }) => kind === "inner" || kind === "middle" || kind === "outer");
  const hasProfile = surfaceBands.length > 0;
  const hasCarcassBands = carcassBands.every((value) => value != null);
  const wholeTire = hasProfile ? null : wholeTireTemperature(surface, carcass, core, hasCarcassBands);
  return {
    surface, carcass, core, surfaceBands, hasProfile, hasCarcassBands,
    /** Readings that take a row each; a surface profile has its own readout. */
    rows: hasProfile ? readings.filter(({ kind }) => kind === "carcass" || kind === "core") : readings,
    available: hasCarcassBands || readings.some(({ value }) => value != null),
    wholeTire,
    showTreadEdges: hasProfile || (surface != null && wholeTire == null),
  };
}
type TireTemperatures = ReturnType<typeof groupTemperatures>;

function tireCenterX(cardWidth: number, outerSide: OuterSide): number {
  if (cardWidth === 80) return cardWidth / 2;
  return outerSide === "left" ? 44 : cardWidth - 44;
}

/** Readouts stack below the tire: temperatures, health, traction state, then curb and puddle when present. */
function cardLayout({ hasProfile, readingRows, readable, hasBrake, outerSide, onRumble, puddleDepth }: {
  hasProfile: boolean; readingRows: number; readable: boolean; hasBrake: boolean; outerSide: OuterSide; onRumble: boolean; puddleDepth: number;
}) {
  const width = hasProfile ? 128 : readable || hasBrake ? 140 : 80;
  const readingStep = readable ? 22 : 12;
  const rowsY = READINGS_Y + (hasProfile ? readingStep : 0);
  const healthY = rowsY + readingRows * readingStep;
  const stateY = healthY + readingStep;
  const curbY = onRumble ? stateY + 10 : stateY;
  const wetY = puddleDepth > 0 ? curbY + 9 : curbY;
  return { width, height: Math.max(145, wetY + 8), cx: tireCenterX(width, outerSide), readingStep, rowsY, healthY, stateY, curbY, wetY };
}

function TireBody({ cx, wholeTire, available, thresholds }: { cx: number; wholeTire: number | null; available: boolean; thresholds: TemperatureScale["thresholds"] }) {
  const emptyFill = available ? "var(--app-bg)" : "var(--app-surface-alt)";
  return (
    <rect x={cx - TIRE_WIDTH / 2} y={TREAD_TOP_Y} width={TIRE_WIDTH} height={TIRE_HEIGHT} rx={6} fill={wholeTire != null ? tireTempColor(wholeTire, thresholds) : emptyFill} fillOpacity={available && wholeTire == null ? 0.6 : undefined} stroke={available ? undefined : "var(--app-text-muted)"} strokeWidth={available ? undefined : 1} />
  );
}

/** Outer tread segment with its rounded shoulder. */
function shoulderPath(x: number, y: number, width: number, left: boolean): string {
  const top = y === TREAD_TOP_Y;
  if (left) return top
    ? `M ${x + 6} ${y} H ${x + width} V ${y + 6} H ${x} Q ${x} ${y} ${x + 6} ${y} Z`
    : `M ${x} ${y} H ${x + width} V ${y + 6} H ${x + 6} Q ${x} ${y + 6} ${x} ${y} Z`;
  return top
    ? `M ${x} ${y} H ${x + width - 6} Q ${x + width} ${y} ${x + width} ${y + 6} H ${x} Z`
    : `M ${x} ${y} H ${x + width} Q ${x + width} ${y + 6} ${x + width - 6} ${y + 6} H ${x} Z`;
}

function TreadEdges({ cx, temperatures: { hasProfile, surfaceBands, surface }, thresholds }: { cx: number; temperatures: TireTemperatures; thresholds: TemperatureScale["thresholds"] }) {
  return [TREAD_TOP_Y, TREAD_BOTTOM_Y].map((y) => [0, 1, 2].map((index) => {
    const x = cx - TIRE_WIDTH / 2 + index * (TIRE_WIDTH / 3);
    const width = TIRE_WIDTH / 3 - (index < 2 ? 1 : 0);
    const color = temperatureColor(hasProfile ? surfaceBands[index]?.value : surface, thresholds);
    return index === 1
      ? <rect key={`${y}-${index}`} x={x} y={y} width={width} height={6} fill={color} />
      : <path key={`${y}-${index}`} d={shoulderPath(x, y, width, index === 0)} fill={color} />;
  }));
}

function TireInterior({ cx, temperatures: { carcass, core, hasCarcassBands }, carcassBands, thresholds }: { cx: number; temperatures: TireTemperatures; carcassBands: CarcassBands; thresholds: TemperatureScale["thresholds"] }) {
  const carcassMaskId = useId();
  const carcassX = cx - TIRE_WIDTH / 2, carcassY = TIRE_CENTER_Y - 23;
  const coreX = cx - CORE_WIDTH / 2, coreY = TIRE_CENTER_Y - 16;
  return (
    <>
      <mask id={carcassMaskId} maskUnits="userSpaceOnUse" mask-type="alpha" x={carcassX} y={carcassY} width={TIRE_WIDTH} height={46}>
        <rect x={carcassX} y={carcassY} width={TIRE_WIDTH} height={46} fill="var(--app-text)" />
        <rect x={coreX} y={coreY} width={CORE_WIDTH} height={32} rx={4} fill="var(--app-text)" />
      </mask>
      <g mask={`url(#${carcassMaskId})`}>
        {core != null && carcass == null && !hasCarcassBands && (
          <rect x={carcassX} y={carcassY} width={TIRE_WIDTH} height={46} fill="var(--app-surface-alt)" />
        )}
        {hasCarcassBands ? carcassBands.map((value, index) => (
          <rect key={index} x={carcassX + index * (TIRE_WIDTH / 3)} y={carcassY} width={TIRE_WIDTH / 3 - (index < 2 ? 1 : 0)} height={46} fill={tireTempColor(value!, thresholds)} />
        )) : carcass != null && (
          <rect x={carcassX} y={carcassY} width={TIRE_WIDTH} height={46} fill={tireTempColor(carcass, thresholds)} />
        )}
      </g>
      {core != null && (
        <rect x={coreX} y={coreY} width={CORE_WIDTH} height={32} rx={4} fill={tireTempColor(core, thresholds)} />
      )}
    </>
  );
}

function SpinMark({ cx, color }: { cx: number; color?: string }) {
  const cy = TIRE_CENTER_Y;
  return (
    <g opacity={0.9}>
      <path d={`M ${cx} ${cy - 9} L ${cx + 9} ${cy + 8} H ${cx - 9} Z`} fill={color} stroke="var(--app-bg)" strokeWidth={1.5} strokeLinejoin="round" />
      <line x1={cx} y1={cy - 2} x2={cx} y2={cy + 2} stroke="var(--app-bg)" strokeWidth={2} strokeLinecap="round" />
      <circle cx={cx} cy={cy + 5} r={1.2} fill="var(--app-bg)" />
      <animate attributeName="opacity" values="0.9;0.4;0.9" dur="0.4s" repeatCount="indefinite" />
    </g>
  );
}

function LockupMark({ cx, color }: { cx: number; color?: string }) {
  return [-6, 6].map((startX) => (
    <line key={startX} x1={cx + startX} y1={TIRE_CENTER_Y - 6} x2={cx - startX} y2={TIRE_CENTER_Y + 6} stroke={color} strokeWidth={2.5} strokeLinecap="round" opacity={0.8}>
      <animate attributeName="opacity" values="0.8;0.3;0.8" dur="0.5s" repeatCount="indefinite" />
    </line>
  ));
}

/** The tire turns with the steering; its spin and lockup flashes turn with it. */
function Tire({ cx, steerAngle, temperatures, carcassBands, thresholds, state, stateColor }: {
  cx: number; steerAngle: number; temperatures: TireTemperatures; carcassBands: CarcassBands; thresholds: TemperatureScale["thresholds"]; state: Traction | null; stateColor?: string;
}) {
  const flashing = state === "lockup" || state === "spin";
  return (
    <g transform={steerAngle !== 0 ? `rotate(${Math.max(-20, Math.min(20, steerAngle))}, ${cx}, ${TIRE_CENTER_Y})` : undefined}>
      {/* Spin/Lock glow ring */}
      {flashing && stateColor && (
        <rect x={cx - TIRE_WIDTH / 2 - 3} y={TREAD_TOP_Y - 3} width={TIRE_WIDTH + 6} height={TIRE_HEIGHT + 6} rx={8} fill="none" stroke={stateColor} strokeWidth={1.5} opacity={0.6}>
          <animate attributeName="opacity" values="0.6;0.2;0.6" dur="0.6s" repeatCount="indefinite" />
        </rect>
      )}
      <TireBody cx={cx} wholeTire={temperatures.wholeTire} available={temperatures.available} thresholds={thresholds} />
      {temperatures.showTreadEdges && <TreadEdges cx={cx} temperatures={temperatures} thresholds={thresholds} />}
      <TireInterior cx={cx} temperatures={temperatures} carcassBands={carcassBands} thresholds={thresholds} />
      {state === "spin" && <SpinMark cx={cx} color={stateColor} />}
      {state === "lockup" && <LockupMark cx={cx} color={stateColor} />}
    </g>
  );
}

function SurfaceProfileReadout({ cx, bands, scale, readable }: { cx: number; bands: TireTemperatureReading[]; scale: TemperatureScale; readable: boolean }) {
  return (
    <>
      <text x={readable ? cx : 2} y={readable ? READINGS_Y : 94} textAnchor={readable ? "middle" : undefined} fill="var(--app-text-muted)" fontSize={readable ? 9 : 8} fontFamily="var(--font-mono)">{m.label_surface()}</text>
      {bands.map(({ kind, value }, index) => (
        <text key={kind} x={readable ? cx + (index - 1) * 26 : 54 + index * 30} y={readable ? READINGS_Y + 12 : 94} textAnchor="middle" fill={temperatureColor(value, scale.thresholds)} fontSize={readable ? 10 : 9} fontWeight="var(--font-weight-bold)" fontFamily="var(--font-mono)">
          {temperatureText(value, scale)}
        </text>
      ))}
    </>
  );
}

function TemperatureReadout({ cx, y, label, display, color, readable, hasProfile }: { cx: number; y: number; label: string; display: string; color: string; readable: boolean; hasProfile: boolean }) {
  if (readable) return (
    <g textAnchor="middle" fontFamily="var(--font-mono)">
      <text x={cx} y={y} fill="var(--app-text-muted)" fontSize={9}>{label}</text>
      <text x={cx} y={y + 12} fill={color} fontSize={12} fontWeight="var(--font-weight-bold)">{display}</text>
    </g>
  );
  if (hasProfile) return (
    <g fontSize={8} fontFamily="var(--font-mono)">
      <text x={2} y={y} fill="var(--app-text-muted)">{label}</text>
      <text x={84} y={y} textAnchor="middle" fill={color} fontWeight="var(--font-weight-bold)">{display}</text>
    </g>
  );
  return (
    <text x={cx} y={y} textAnchor="middle" fill={color} fontSize={8} fontWeight="var(--font-weight-bold)" fontFamily="var(--font-mono)">
      {label} {display}
    </text>
  );
}

function HealthReadout({ cx, y, caption, wear, available, readable }: { cx: number; y: number; caption: string; wear: number; available: boolean; readable: boolean }) {
  const display = healthText(wear, available);
  return readable ? <g textAnchor="middle" fill="var(--app-text-muted)" fontFamily="var(--font-mono)">
    <text x={cx} y={y} fontSize={9}>{caption}</text>
    <text x={cx} y={y + 12} fontSize={12}>{display}</text>
  </g> : <text x={cx} y={y} textAnchor="middle" fill="var(--app-text-muted)" fontSize={8} fontFamily="var(--font-mono)">
    {caption} {display}
  </text>;
}

function StateReadout({ cx, y, status }: { cx: number; y: number; status: TireState | null }) {
  return status ? (
    <text x={cx} y={y} textAnchor="middle" fill={status.color} fontSize={8} fontWeight="var(--font-weight-bold)" fontFamily="var(--font-mono)">
      {status.label}
    </text>
  ) : (
    <text x={cx} y={y} textAnchor="middle" fill="var(--status-unavailable)" fontSize={8} fontFamily="var(--font-mono)">
      —
    </text>
  );
}

/** Brake disc beside tire, matching live dashboard placement. */
function BrakeDisc({ cx, temperature, isRear, outerSide, scale: { tempFn, tempUnit }, readable }: { cx: number; temperature: number; isRear: boolean; outerSide: OuterSide; scale: TemperatureScale; readable: boolean }) {
  const cy = TIRE_CENTER_Y;
  const { barX, textX, textAnchor } = outerSide === "left"
    ? { barX: cx + 31, textX: cx + 42, textAnchor: "start" as const }
    : { barX: cx - 39, textX: cx - 43, textAnchor: "end" as const };
  return (
    <g fill={brakeTempColor(temperature, isRear)}>
      <rect x={barX} y={cy - 16} width={7} height={32} />
      {readable ? <g textAnchor={textAnchor} fontFamily="var(--font-mono)">
        <text x={textX} y={cy - 5} fontSize={9}>{m.wheel_brake_short()}</text>
        <text x={textX} y={cy + 8} fontSize={12} fontWeight="var(--font-weight-bold)">{tempFn(temperature).toFixed(0)}°{tempUnit}</text>
      </g> : <text x={textX} y={cy + 3} textAnchor={textAnchor} fontSize={8} fontWeight="var(--font-weight-bold)" fontFamily="var(--font-mono)">
        {m.wheel_brake_short()} {tempFn(temperature).toFixed(0)}°{tempUnit}
      </text>}
    </g>
  );
}

/**
 * WheelCard — SVG tire visualization for a single wheel.
 * Surface temperature colors three segments at each tread edge;
 * carcass fills the inner layer, with the core on top when available.
 * Spin/lockup flashes rotate with the steered wheel.
 */
export function WheelCard({
  label,
  temperatureReadings,
  carcassBands,
  wear,
  tireStatus,
  outerSide,
  traction,
  steerAngle,
  thresholds,
  tempFn,
  tempUnit,
  onRumble,
  puddleDepth,
  brakeTemp,
  showWheelState,
  tempCaption,
  healthCaption,
  healthAvailable,
  readable = false,
}: {
  label: string;
  temperatureReadings: TireTemperatureReading[];
  carcassBands: CarcassBands;
  wear: number;
  /** Resolved with the data panel (`resolveTireStatuses`); null when the game cannot supply it. */
  tireStatus: TireState | null;
  outerSide: OuterSide;
  traction: Traction;
  steerAngle: number;
  thresholds: { cold: number; warm: number; hot: number };
  tempFn: (f: number) => number;
  tempUnit: string;
  onRumble: boolean;
  puddleDepth: number;
  brakeTemp?: number;
  showWheelState: boolean;
  tempCaption: string;
  healthCaption: string;
  healthAvailable: boolean;
  readable?: boolean;
}) {
  const scale = { thresholds, tempFn, tempUnit };
  const temperatures = groupTemperatures(temperatureReadings, carcassBands);
  const { hasProfile, surfaceBands, rows } = temperatures;
  const { width, height, cx, readingStep, rowsY, healthY, stateY, curbY, wetY } = cardLayout({
    hasProfile, readingRows: rows.length, readable, hasBrake: brakeTemp != null, outerSide, onRumble, puddleDepth,
  });
  const description = wheelDescription(label, temperatureReadings, scale, { brakeTemp, health: `${healthCaption}: ${healthText(wear, healthAvailable, m.analyse_unavailable())}` });

  return (
    <div className="flex flex-col items-center">
      <svg role="img" aria-label={description} viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
        {/* Use canonical wheel state from vehicle-dynamics */}
        <Tire cx={cx} steerAngle={steerAngle} temperatures={temperatures} carcassBands={carcassBands} thresholds={thresholds} state={showWheelState ? traction : null} stateColor={tireStatus?.color} />
        {hasProfile && <SurfaceProfileReadout cx={cx} bands={surfaceBands} scale={scale} readable={readable} />}
        {rows.map(({ kind, value }, index) => (
          <TemperatureReadout key={kind} cx={cx} y={rowsY + index * readingStep} label={temperatureLabels[kind]?.() ?? tempCaption} display={temperatureText(value, scale)} color={temperatureColor(value, thresholds)} readable={readable} hasProfile={hasProfile} />
        ))}
        <HealthReadout cx={cx} y={healthY} caption={healthCaption} wear={wear} available={healthAvailable} readable={readable} />
        <StateReadout cx={cx} y={stateY} status={showWheelState ? tireStatus : null} />
        {brakeTemp != null && <BrakeDisc cx={cx} temperature={brakeTemp} isRear={label.startsWith("R")} outerSide={outerSide} scale={scale} readable={readable} />}

        {/* Theme-owned curb and puddle surface indicators */}
        {onRumble && (
          <text x={cx} y={curbY} textAnchor="middle" fill="var(--track-curb-right)" fontSize={7} fontWeight="var(--font-weight-bold)" fontFamily="var(--font-mono)">
            {m.analyse_dynamics_curb()}
          </text>
        )}
        {puddleDepth > 0 && (
          <text x={cx} y={wetY} textAnchor="middle" fill="var(--surface-wet)" fontSize={7} fontWeight="var(--font-weight-bold)" fontFamily="var(--font-mono)">
            {m.analyse_dynamics_wet()} {(puddleDepth * 100).toFixed(0)}%
          </text>
        )}
      </svg>
    </div>
  );
}

const TILE_WIDTH = 158;
const TILE_TIRE_X = 44;
const TILE_COLUMN_WIDTH = 66;
const TILE_TIRE_SCALE = 1.7;
const TILE_ROW_STEP = 28;
const TILE_TOP_Y = 2;
const TILE_TREAD_TEXT_Y = 123;
const TILE_BOTTOM_Y = 127;

interface TileRow { id: string; label?: string; value: string; suffix?: string; color: string }

/** One wheel for small panels: the tire with its tread temperatures below, and every other reading in large text beside it. */
export function WheelTile({ label, temperatureReadings, carcassBands, outerSide, thresholds, tempFn, tempUnit, brakeTempC, healthPct, pressure }: TemperatureScale & {
  label: string;
  temperatureReadings: TireTemperatureReading[];
  carcassBands: CarcassBands;
  outerSide: OuterSide;
  brakeTempC?: number;
  healthPct?: number;
  pressure?: { value: string; unit: string };
}) {
  const scale = { thresholds, tempFn, tempUnit };
  const isRear = label.startsWith("R");
  const tireTemperature = (value: number | null) => value == null ? "—" : tempFn(value).toFixed(0);
  const temperatures = groupTemperatures(temperatureReadings, carcassBands);
  const { core } = temperatures;
  const health = healthPct === undefined ? undefined : `${healthPct.toFixed(0)}%`;
  const rows: TileRow[] = temperatures.rows.filter(({ kind, value }) => kind !== "core" || value == null).map(({ kind, value }) => ({
    id: kind, label: temperatureLabels[kind]?.() ?? m.analyse_wheels_temp(), value: tireTemperature(value), color: temperatureColor(value, thresholds),
  }));
  if (brakeTempC !== undefined) rows.push({ id: "brake", label: m.wheel_brake_short(), value: tempFn(brakeTempC).toFixed(0), color: brakeTempColor(brakeTempC, isRear) });
  if (health !== undefined) rows.push({ id: "health", value: health, suffix: m.streaming_health_suffix(), color: "var(--app-text)" });
  if (pressure) rows.push({ id: "pressure", value: pressure.value, suffix: pressure.unit, color: "var(--app-text)" });

  const tireX = outerSide === "left" ? TILE_TIRE_X : TILE_WIDTH - TILE_TIRE_X;
  const columnX = outerSide === "left" ? TILE_WIDTH - TILE_COLUMN_WIDTH : 0;
  const firstRowY = (TILE_TOP_Y + TILE_BOTTOM_Y) / 2 + 6 - ((rows.length - 1) / 2) * TILE_ROW_STEP;
  const top = Math.min(TILE_TOP_Y, firstRowY - 16);
  const bottom = Math.max(TILE_BOTTOM_Y, firstRowY + (rows.length - 1) * TILE_ROW_STEP + 4);
  const description = wheelDescription(label, temperatureReadings, scale, {
    brakeTemp: brakeTempC,
    health: health && `${m.analyse_wheels_health()}: ${health}`,
    pressure: pressure && `${pressure.value} ${pressure.unit}`,
  });

  return (
    <svg role="img" aria-label={description} viewBox={`0 ${top} ${TILE_WIDTH} ${bottom - top}`} width={TILE_WIDTH} height={bottom - top} fontFamily="var(--font-mono)" fontWeight="var(--font-weight-bold)">
      <g transform={`translate(${tireX} ${TIRE_CENTER_Y}) scale(${TILE_TIRE_SCALE}) translate(0 ${-TIRE_CENTER_Y})`}>
        <Tire cx={0} steerAngle={0} temperatures={temperatures} carcassBands={carcassBands} thresholds={thresholds} state={null} />
      </g>
      {core != null && <text x={tireX} y={TIRE_CENTER_Y + 6} textAnchor="middle" fontSize={19} fill="white" stroke="black" strokeOpacity={0.6} strokeWidth={3} paintOrder="stroke" strokeLinejoin="round">{tireTemperature(core)}</text>}
      {brakeTempC !== undefined && <rect x={outerSide === "left" ? tireX + 38 : tireX - 45} y={TIRE_CENTER_Y - 27} width={7} height={54} rx={1.5} fill={brakeTempColor(brakeTempC, isRear)} />}
      {temperatures.surfaceBands.map(({ kind, value }, index) => (
        <text key={kind} x={tireX + (index - 1) * 29} y={TILE_TREAD_TEXT_Y} textAnchor="middle" fontSize={15} fill={temperatureColor(value, thresholds)}>{tireTemperature(value)}</text>
      ))}
      {rows.map(({ id, label: caption, value, suffix, color }, index) => {
        // The brake number sits next to the brake disc, which is on the inner side of the tire.
        const startsAtTire = id === "brake" && outerSide === "left";
        return <g key={id} transform={`translate(${columnX} ${firstRowY + index * TILE_ROW_STEP})`}>
          {caption && <text x={startsAtTire ? TILE_COLUMN_WIDTH : 0} textAnchor={startsAtTire ? "end" : "start"} fontSize={9} fontWeight="normal" fill="var(--app-text-muted)">{caption}</text>}
          <text x={startsAtTire ? 0 : TILE_COLUMN_WIDTH} textAnchor={startsAtTire ? "start" : "end"} fontSize={17} fill={color}>
            {value}{suffix && <tspan dx={3} fontSize={10} fill="var(--app-text-muted)">{suffix}</tspan>}
          </text>
        </g>;
      })}
    </svg>
  );
}
