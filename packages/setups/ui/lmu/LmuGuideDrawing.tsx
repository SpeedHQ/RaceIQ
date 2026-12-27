import type { CSSProperties, ReactNode } from "react";
import { m } from "@raceiq/client-platform/messages";

interface Setting { high: boolean; axle?: "front" | "rear" }

// These are explanations, not simulations or setup-value scales.
function Tyre({ x, y = 150, tilt = 0, motion = "" }: { x: number; y?: number; tilt?: number; motion?: string }) {
  return <g transform={`translate(${x} ${y}) rotate(${tilt} 0 62)`}>
    <ellipse className="guide-object-shadow" cy="61" rx="48" ry="9" />
    <g className={motion}>
      <rect className="guide-rubber-side" x="-39" y="-62" width="78" height="124" rx="28" />
      <rect className="guide-rubber" x="-30" y="-62" width="60" height="124" rx="23" />
      <path className="guide-tyre-edge" d="M-24 38V-38Q-24 -53 -12 -55" />
      {[-36, -18, 0, 18, 36].map(y => <g key={y} opacity="0.7">
        <path className="guide-tread" d={`M-26 ${y - 6}L-8 ${y + 3}M8 ${y + 3}L26 ${y - 6}`} />
      </g>)}
      <path className="guide-tread" d="M-5 -54V54M5 -54V54" />
      <rect className="guide-tyre-band" x="-2" y="-58" width="4" height="116" rx="2" />
    </g>
  </g>;
}

function Force({ x, y, rotate = 0, small = false }: { x: number; y: number; rotate?: number; small?: boolean }) {
  return <g transform={`translate(${x} ${y}) rotate(${rotate}) scale(${small ? 0.65 : 1})`}>
    <g className="guide-motion-force">
      <path className="guide-force-tail" d="M-5 -32H5V5H15L0 24L-15 5H-5Z" />
      <path className="guide-force-echo" d="M-10 -43L0 -33L10 -43" />
    </g>
  </g>;
}

function Label({ x, y = 246, children }: { x: number; y?: number; children: ReactNode }) {
  return <text className="guide-label" x={x} y={y} textAnchor="middle">{children}</text>;
}
function Ground() {
  return <g>
    <ellipse className="guide-floor-shadow" cx="300" cy="216" rx="225" ry="15" />
    <path className="guide-ground-face" d="M65 211H535L550 223H50Z" />
    <rect className="guide-ground" x="50" y="223" width="500" height="5" rx="2" />
  </g>;
}

function Battery({ x = 370, charge = true }: { x?: number; charge?: boolean }) {
  return <g transform={`translate(${x} 100)`}>
    <ellipse className="guide-object-shadow" cx="65" cy="101" rx="83" ry="10" />
    <path className="guide-housing-side" d="M15 -8H127Q140 -8 140 6V72L125 90V10Z" />
    <rect className="guide-housing" width="125" height="90" rx="16" />
    <rect className="guide-battery-well" x="8" y="8" width="109" height="74" rx="10" />
    <rect className="guide-metal" x="125" y="30" width="9" height="30" rx="3" />
    {[0, 1, 2, 3].map(i => <rect key={i} className={`guide-energy-cell guide-motion-${charge ? "charge" : "drain"}`} style={{ animationDelay: `${i * -0.3}s` }} x={15 + i * 25} y="16" width="20" height="58" rx="5" />)}
    <path className="guide-battery-symbol" d="M68 27L50 48H63L56 65L76 43H63Z" />
  </g>;
}

function Disc({ x, hot = false }: { x: number; hot?: boolean }) {
  return <g transform={`translate(${x} 145)`}>
    <ellipse className="guide-object-shadow" cy="68" rx="70" ry="11" />
    <circle className="guide-disc-edge" cx="5" cy="3" r="61" />
    <circle className="guide-disc-face" r="58" />
    <circle className={hot ? "guide-disc-heat guide-motion-heat" : "guide-disc-heat"} r="50" opacity={hot ? 0.7 : 0.08} />
    <circle className="guide-disc-track" r="45" />
    <circle className="guide-disc-track" r="36" />
    <g className="guide-motion-spin">{[0, 45, 90, 135, 180, 225, 270, 315].map(angle => <g key={angle} transform={`rotate(${angle})`}>
      <rect className="guide-disc-slot" x="-3" y="-48" width="6" height="16" rx="3" transform="rotate(18 0 -40)" />
      <circle className="guide-disc-slot" cy="-28" r="2.5" />
    </g>)}</g>
    <circle className="guide-hub" r="22" />
    <circle className="guide-metal" r="11" />
    <circle className="guide-disc-slot" r="5" />
    <rect className="guide-caliper-side" x="38" y="-36" width="30" height="75" rx="11" />
    <rect className="guide-caliper" x="34" y="-39" width="27" height="70" rx="10" />
    <path className="guide-caliper-detail" d="M41 -24V19M48 -24V19" />
  </g>;
}

function Spring({ x, stiff = false }: { x: number; stiff?: boolean }) {
  return <g transform={`translate(${x} 55)`}>
    <ellipse className="guide-object-shadow" cy="163" rx="67" ry="9" />
    <rect className="guide-metal" x="-7" width="14" height="150" rx="7" />
    <rect className="guide-damper-shell" x="-15" y="76" width="30" height="65" rx="9" />
    <g className={`guide-motion-${stiff ? "stiff" : "spring"}`}>
      <rect className="guide-spring-seat" x="-43" y="138" width="86" height="16" rx="8" />
      <path className="guide-coil-back" d="M-30 31C-30 13 30 13 30 31S-30 49 -30 49S30 67 30 67S-30 85 -30 85S30 103 30 103S-30 121 -30 121" />
      <path className="guide-coil" d="M30 31C30 44 -30 36 -30 49S30 54 30 67S-30 72 -30 85S30 90 30 103S-30 108 -30 121C-30 133 30 125 30 138" />
      <path className="guide-coil-light" d="M30 31C30 44 -30 36 -30 49S30 54 30 67S-30 72 -30 85S30 90 30 103S-30 108 -30 121C-30 133 30 125 30 138" />
      <rect className="guide-spring-seat" x="-43" width="86" height="16" rx="8" />
    </g>
  </g>;
}

interface CornerLine {
  ideal: string;
  path: string;
  steer: { entry: number; angle: number; exit: number };
}
const ENTRY_LINE = "M90 205C230 205 310 165 390 65";
const MID_LINE = "M100 205C160 65 360 45 475 135";
const OVERSTEER = { entry: -18, angle: 22, exit: 22 };
const CORNER_LINES = {
  entryUnder: { ideal: ENTRY_LINE, path: "M90 205C250 205 390 175 510 120", steer: { entry: -28, angle: -28, exit: -28 } },
  midUnder: { ideal: MID_LINE, path: "M100 205C145 25 385 5 515 145", steer: { entry: -22, angle: -22, exit: -22 } },
  entrySnap: { ideal: ENTRY_LINE, path: "M90 205C230 205 325 170 285 75", steer: OVERSTEER },
  midOver: { ideal: MID_LINE, path: "M100 205C160 65 330 30 360 115", steer: OVERSTEER },
  exitPush: { ideal: ENTRY_LINE, path: "M90 205C230 205 345 165 510 150", steer: { entry: -14, angle: -14, exit: 0 } },
} satisfies Record<string, CornerLine>;

function Corner({ ideal, path, steer }: CornerLine) {
  const steering = {
    "--guide-steer-entry": `${steer.entry}deg`,
    "--guide-steer-angle": `${steer.angle}deg`,
    "--guide-steer-exit": `${steer.exit}deg`,
  } as CSSProperties;
  return <g>
    <path className="guide-road-edge" d={ideal} />
    <path className="guide-road" d={ideal} />
    <path className="guide-ideal" d={ideal} />
    <path className="guide-route-shadow" d={path} />
    <path className="guide-actual guide-motion-route" pathLength="1" d={path} />
    <g className="guide-motion-corner" style={{ offsetPath: `path('${path}')`, offsetRotate: "auto", ...steering }}>
      <ellipse className="guide-marker-halo" rx="34" ry="27" />
      <path className="guide-alignment" d="M-25 0H25" />
      <path className="guide-front-axle" d="M0 -17V17" />
      {[-17, 17].map(y => <g key={y} transform={`translate(0 ${y})`}>
        <g className="guide-motion-steer">
          <rect className="guide-steering-tyre" x="-15" y="-7" width="30" height="14" rx="4" />
          <path className="guide-steering-tread" d="M-11 -2H11M-11 2H11" />
          <path className="guide-steering-edge" d="M-11 -6H11" />
        </g>
        <circle className="guide-metal" r="2" />
      </g>)}
      <path className="guide-marker" d="M24 0L16 -5L16 5Z" />
    </g>
    <Label x={300}>{m.lmu_guide_front()}</Label>
  </g>;
}

function AeroFlow({ paths }: { paths: string[] }) {
  return <g>{paths.map((d, index) => <g key={index}>
    <path className="guide-aero-streamline" d={d} />
    <path className="guide-airflow guide-motion-air" style={{ animationDelay: `${index * -0.4}s` }} d={d} />
  </g>)}</g>;
}

interface WingFlow { angle: number; upper: [number, number]; blade: [number, number]; lower: [number, number]; floor: [number, number] }
const WING_FLOW: Record<"high" | "low", WingFlow> = {
  high: { angle: -16, upper: [44, 38], blade: [70, 57], lower: [115, 90], floor: [147, 125] },
  low: { angle: -4, upper: [65, 64], blade: [100, 93], lower: [144, 132], floor: [171, 161] },
};

function RearWing({ high }: { high: boolean }) {
  const { angle, upper, blade, lower, floor } = WING_FLOW[high ? "high" : "low"];
  return <g>
    <rect className="guide-aero-carbon" x="315" y="199" width="70" height="8" rx="2" />
    <rect className="guide-aero-mount" x="342" y="109" width="12" height="90" rx="2" />
    <g transform={`translate(300 116) rotate(${angle})`}>
      <path className="guide-aero-blade" d="M-100 0C-108 -10 -80 -16 -45 -12Q25 -6 110 0Q5 36 -60 22Q-100 14 -100 0Z" />
      <path className="guide-aero-blade-edge" d="M-100 0Q-100 14 -60 22Q5 36 110 0" />
      <path className="guide-aero-surface-highlight" d="M-91 -7Q-65 -15 -45 -12Q25 -6 110 0" />
    </g>
    <AeroFlow paths={[
      `M45 68C160 68 225 62 302 64S448 ${upper[0]} 555 ${upper[1]}`,
      `M45 97C150 97 175 82 260 88S430 ${blade[0]} 555 ${blade[1]}`,
      `M45 124C140 124 170 155 280 157S440 ${lower[0]} 555 ${lower[1]}`,
      `M45 157C160 157 210 177 300 178S449 ${floor[0]} 555 ${floor[1]}`,
    ]} />
    <Force x={300} y={186} small={!high} />
    <Label x={300}>{m.lmu_guide_rear()}</Label>
  </g>;
}

function FrontSplitter({ high }: { high: boolean }) {
  const lip = high ? 169 : 215;
  return <g>
    <rect className="guide-ground" x="50" y="211" width="500" height="5" rx="2" />
    <rect className="guide-aero-mount" x="354" y="108" width="14" height="64" rx="2" />
    <rect className="guide-aero-carbon" x="342" y="104" width="38" height="7" rx="2" />
    <rect className="guide-aero-pressure" x={lip} y="184" width={450 - lip} height="16" opacity={high ? 0.24 : 0.1} />
    <path className="guide-aero-blade" d={`M${lip} 172H450V180H${lip + 5}Q${lip} 180 ${lip} 172Z`} />
    <path className="guide-aero-blade-edge" d={`M${lip} 172H450`} />
    <path className="guide-aero-splitter-stay" d={`M${lip + 38} 172L354 111`} />
    <circle className="guide-metal" cx={lip + 38} cy="172" r="3" />
    <AeroFlow paths={[
      "M45 118H555",
      `M45 150C125 150 ${lip - 12} 151 ${lip + 20} 158S450 156 555 154`,
      `M45 183C125 183 ${lip - 12} 182 ${lip + 20} 187S450 ${high ? 190 : 188} 555 ${high ? 184 : 187}`,
      "M45 204C160 204 220 203 300 203S455 205 555 204",
    ]} />
    <Force x={lip + 60} y={132} small={!high} />
    <Label x={300}>{m.lmu_guide_front()}</Label>
  </g>;
}

function ToeWheel({ x, y, angle }: { x: number; y: number; angle: number }) {
  return <g transform={`translate(${x} ${y})`}>
    <path className="guide-alignment" d="M0 -45V45" />
    <g transform={`rotate(${angle})`}>
      <rect className="guide-rubber" x="-20" y="-34" width="40" height="68" rx="9" />
      <path className="guide-tread" d="M-10 -29V29M0 -29V29M10 -29V29" />
      <path className="guide-tyre-band" d="M-19 -34H19V-29H-19Z" />
    </g>
  </g>;
}

function DifferentialWheel({ x, outside, high }: { x: number; outside: boolean; high: boolean }) {
  // Rotation over the same conceptual interval; stronger coupling narrows the difference.
  const turn = high ? outside ? 110 : 90 : outside ? 150 : 50;
  const angle = turn * Math.PI / 180;
  return <g transform={`translate(${x} 135)`}>
    <circle className="guide-rubber" r="45" />
    <circle className="guide-hub" r="29" />
    <circle className="guide-metal" r="10" />
    <path className="guide-measurement" d={`M0 -57A57 57 0 0 1 ${57 * Math.sin(angle)} ${-57 * Math.cos(angle)}`} />
    <g className="guide-motion-diff-wheel" style={{ "--guide-wheel-turn": `${turn}deg` } as CSSProperties}>
      <circle r="62" fill="none" />
      <path className="guide-tyre-band" d="M-3 -42H3V-19H-3Z" />
      <path className="guide-force-tail" d="M-5 -62L7 -57L-5 -52Z" />
    </g>
  </g>;
}

function pressure({ high }: Setting) {
  const contact = high ? { glow: 32, x: 269, width: 62, needle: 48 } : { glow: 52, x: 250, width: 100, needle: -48 };
  return <g><Ground /><Tyre x={300} motion="guide-motion-squash" />
    <ellipse className="guide-contact-glow guide-motion-contact" cx="300" cy="212" rx={contact.glow} ry="8" />
    <rect className="guide-contact guide-motion-contact" x={contact.x} y="209" width={contact.width} height="7" rx="3" />
    <Force x={300} y={48} />
    <g transform="translate(430 115)">
      <circle className="guide-gauge-shell" r="38" />
      <circle className="guide-gauge-well" r="32" />
      <path className="guide-gauge-arc" d="M-26 12A29 29 0 1 1 26 12" />
      <g transform={`rotate(${contact.needle})`}><path className="guide-gauge-needle" d="M-3 7L0 -24L3 7Z" /></g>
      <circle className="guide-metal" r="5" />
    </g>
    <Label x={300}>{m.lmu_guide_grip()}</Label></g>;
}

function camber({ high }: Setting) {
  return <g><Ground /><Tyre x={300} tilt={high ? -16 : -4} />
    <ellipse className="guide-contact-glow" cx="300" cy="214" rx="43" ry="7" />
    <path className="guide-alignment" d="M300 50V211" />
    <Force x={300} y={48} /><Force x={435} y={152} rotate={90} /><Label x={300}>{m.lmu_guide_load()}</Label></g>;
}

function toe({ high }: Setting) {
  const angle = high ? 14 : 2;
  return <g>
    <ToeWheel x={190} y={78} angle={-angle} /><ToeWheel x={410} y={78} angle={angle} />
    <ToeWheel x={190} y={188} angle={angle} /><ToeWheel x={410} y={188} angle={-angle} />
    <Label x={300} y={83}>{m.lmu_guide_front()}</Label><Label x={300} y={193}>{m.lmu_guide_rear()}</Label>
  </g>;
}

function caster({ high }: Setting) {
  const { trail, axis, pivot } = high ? { trail: 292, axis: 365, pivot: 351 } : { trail: 310, axis: 345, pivot: 338 };
  return <g><Ground />
    <circle className="guide-rubber" cx="330" cy="166" r="45" />
    <circle className="guide-disc-face" cx="330" cy="166" r="29" />
    <circle className="guide-hub" cx="330" cy="166" r="11" />
    <path className="guide-alignment" d="M330 55V214" />
    <path className="guide-steering-axis" d={`M${axis} 55L${trail} 211`} />
    <circle className="guide-metal" cx={pivot} cy="85" r="8" />
    <path className="guide-measurement" d={`M${trail} 220H330M${trail} 215V225M330 215V225`} />
    <Force x={145} y={145} rotate={90} /><Label x={145}>{m.lmu_guide_front()}</Label>
  </g>;
}

function rideHeight({ high, axle }: Setting) {
  // Change one axle at a time; the opposite axle remains at the same height.
  const changed = high ? 117 : 160;
  const [front, rear] = axle === "rear" ? [140, changed] : [changed, 140];
  return <g><Ground />
    <path className="guide-housing-side" d={`M140 ${front}L460 ${rear}L480 ${rear + 12}L120 ${front + 12}Z`} />
    <path className="guide-accent" d={`M120 ${front + 12}L480 ${rear + 12}V${rear + 17}L120 ${front + 17}Z`} />
    <path className="guide-measurement" d={`M95 ${front + 17}V211M87 ${front + 17}H103M87 211H103M505 ${rear + 17}V211M497 ${rear + 17}H513M497 211H513`} />
    <Label x={180}>{m.lmu_guide_front()}</Label><Label x={420}>{m.lmu_guide_rear()}</Label>
  </g>;
}

function springs({ high, axle }: Setting) {
  return <g><Spring x={300} stiff={high} /><Force x={165} y={110} />
    <Label x={300}>{axle === "front" ? m.lmu_guide_front() : axle === "rear" ? m.lmu_guide_rear() : m.lmu_guide_suspension()}</Label></g>;
}

function antiRollBars() {
  return <g><Tyre x={160} motion="guide-motion-lift" /><Tyre x={440} motion="guide-motion-drop" />
    <rect className="guide-housing" x="232" y="107" width="25" height="30" rx="6" />
    <rect className="guide-housing" x="343" y="107" width="25" height="30" rx="6" />
    <g className="guide-motion-roll">
      <path className="guide-coil-back" d="M160 154L185 122H415L440 154" />
      <path className="guide-coil" d="M160 154L185 122H415L440 154" />
    </g>
    <Force x={90} y={130} /><Force x={510} y={170} rotate={180} /><Label x={300}>{m.lmu_guide_load()}</Label></g>;
}

function dampers({ high }: Setting) {
  return <g><g transform="translate(300 45)">
    <ellipse className="guide-object-shadow" cy="181" rx="71" ry="10" />
    <rect className="guide-damper-shell" x="-42" y="55" width="84" height="120" rx="16" />
    <rect className="guide-damper-window" x="-31" y="69" width="62" height="89" rx="9" />
    <rect className="guide-fluid" x="-30" y="113" width="60" height="44" rx="8" />
    <g className={high ? "guide-motion-piston-stiff" : "guide-motion-piston"}>
      <rect className="guide-metal" x="-8" width="16" height="112" rx="5" />
      <rect className="guide-piston" x="-29" y="102" width="58" height="14" rx="5" />
      <path className="guide-fluid-flow" d="M-15 122V140M0 122V148M15 122V140" />
    </g>
    <rect className="guide-spring-seat" x="-53" y="166" width="106" height="14" rx="7" />
  </g><Force x={160} y={120} /><Label x={300}>{m.lmu_guide_suspension()}</Label></g>;
}

function bumpstops() {
  return <g><Ground /><rect className="guide-metal" x="290" y="50" width="20" height="145" rx="8" />
    <rect className="guide-warm guide-motion-bumpstop" x="255" y="75" width="90" height="45" rx="16" />
    <rect className="guide-housing guide-motion-stop" x="220" y="163" width="160" height="25" rx="10" />
    <Force x={175} y={155} rotate={180} /><Label x={300}>{m.lmu_guide_load()}</Label></g>;
}

function thirdSpring({ high }: Setting) {
  return <g><Ground /><Tyre x={140} /><Tyre x={460} /><Spring x={300} stiff={high} />
    <rect className="guide-housing" x="160" y="185" width="280" height="16" rx="8" />
    <Force x={140} y={50} small /><Force x={460} y={50} small /><Label x={300}>{m.lmu_guide_suspension()}</Label></g>;
}

function brakeBalance(high: boolean, motion: string) {
  return <g><Disc x={180} /><Disc x={420} />
    <Force x={85} y={145} rotate={-90} small={!high} /><Force x={515} y={145} rotate={90} small={high} />
    <rect className="guide-track" x="245" y="136" width="110" height="18" rx="9" />
    <circle className={`guide-accent ${motion}`} cx={high ? 270 : 330} cy="145" r="13" />
    <Label x={180}>{m.lmu_guide_front()}</Label><Label x={420}>{m.lmu_guide_rear()}</Label></g>;
}

function brakePressure() {
  return <g><rect className="guide-housing" x="110" y="95" width="60" height="100" rx="14" />
    <rect className="guide-accent guide-motion-pedal" x="120" y="105" width="40" height="70" rx="8" />
    <Force x={250} y={145} rotate={-90} /><Disc x={410} hot /><Label x={300}>{m.lmu_guide_braking()}</Label></g>;
}

function brakeDucts({ high }: Setting) {
  const [top, bottom] = high ? [103, 183] : [122, 164];
  return <g><Disc x={385} hot={!high} />
    <path className="guide-housing-side" d="M88 110L250 122V169L88 182Z" />
    <path className="guide-duct" d={`M80 ${top}L245 121V164L80 ${bottom}Z`} />
    {[0, 1, 2].map(i => <path key={i} className="guide-airflow guide-motion-air" style={{ animationDelay: `${i * -0.5}s` }} d={`M60 ${125 + i * 18}H305Q350 ${125 + i * 18} 415 ${95 + i * 50}T525 ${100 + i * 47}`} />)}
    <Label x={180}>{m.lmu_guide_flow()}</Label><Label x={385}>{m.lmu_guide_braking()}</Label></g>;
}

function coldTyres() {
  return <g><Tyre x={190} /><Disc x={405} hot />
    <path className="guide-thermal-transfer guide-motion-air" d="M360 155Q300 100 230 155" />
    <path className="guide-snow" d="M115 72V108M99 81L131 99M99 99L131 81" />
    <Label x={190}>{m.lmu_guide_grip()}</Label><Label x={405}>{m.lmu_guide_braking()}</Label></g>;
}

function differential(high: boolean, label: string, axle: string, forces: ReactNode) {
  return <g>
    <rect className="guide-metal" x="135" y="126" width="330" height="18" rx="9" />
    <rect className="guide-housing" x="255" y="95" width="90" height="80" rx="18" />
    {[0, 1, 2, 3].slice(0, high ? 4 : 2).map(i =>
      <path key={i} className="guide-controller-signal" d={`M${275 + i * 12} 111v48`} />)}
    <DifferentialWheel x={135} outside={false} high={high} />
    <DifferentialWheel x={465} outside high={high} />
    {forces}
    <Label x={300} y={24}>{label}</Label>
    <Label x={135} y={215}>{m.lmu_guide_inside_wheel()}</Label>
    <Label x={465} y={215}>{m.lmu_guide_outside_wheel()}</Label>
    <Label x={300}>{axle}</Label>
  </g>;
}

function torqueDifferential(high: boolean, label: string, axle: string, rotate = 0) {
  return differential(high, label, axle, <Force x={300} y={65} rotate={rotate} small />);
}
function preloadDifferential({ high }: Setting) {
  return differential(high, m.lmu_setup_field_diff_preload(), m.lmu_guide_rear(),
    <><Force x={225} y={135} rotate={-90} small /><Force x={375} y={135} rotate={90} small /></>);
}
function frontDifferential({ high }: Setting) {
  return torqueDifferential(high, m.dataguide_torque(), m.lmu_guide_front());
}

function electronics() {
  return <g><Ground /><Tyre x={180} motion="guide-motion-slip" />
    <g transform="translate(350 98)">
      <rect className="guide-housing-side" x="5" y="5" width="116" height="102" rx="18" />
      <rect className="guide-housing" width="116" height="102" rx="18" />
      <rect className="guide-battery-well" x="12" y="12" width="92" height="78" rx="9" />
      <path className="guide-controller-signal guide-motion-signal" d="M23 53H35L44 32L55 72L66 43L75 53H94" />
      <circle className="guide-accent" cx="93" cy="23" r="3" />
    </g>
    <Force x={270} y={145} rotate={-90} small /><Label x={300}>{m.lmu_guide_grip()}</Label></g>;
}

function frontLock() {
  return <g><Ground /><Tyre x={300} />
    <path className="guide-skid guide-motion-air" d="M275 215V170M325 215V170" />
    <g transform="translate(435 125)"><path className="guide-warm" d="M0 -32L34 27Q36 32 30 32H-30Q-36 32 -34 27Z" />
      <rect className="guide-battery-well" x="-3" y="-11" width="6" height="22" rx="3" /><circle className="guide-battery-well" cy="21" r="3" /></g>
    <Force x={300} y={48} /><Label x={300}>{m.lmu_guide_front()}</Label></g>;
}

function exitSpin() {
  return <g><Ground /><Tyre x={300} motion="guide-motion-slip" />
    <path className="guide-skid guide-motion-air" d="M273 185Q250 205 220 200M327 185Q350 205 380 200" />
    <Force x={300} y={48} /><Label x={300}>{m.lmu_guide_rear()}</Label></g>;
}

function energyBudget({ high }: Setting) {
  const level = high ? { y: 25, height: 84 } : { y: 55, height: 54 };
  return <g>
    <g transform="translate(175 143)">
      <ellipse className="guide-object-shadow" cy="71" rx="74" ry="9" />
      <circle className="guide-gauge-shell" r="66" />
      <circle className="guide-gauge-well" r="52" />
      <path className="guide-energy-arc guide-motion-budget" d="M-38 25A46 46 0 1 1 38 25" />
      <text className="guide-gauge-text" textAnchor="middle" y="7">NRG</text>
    </g>
    <g transform="translate(390 78)">
      <ellipse className="guide-object-shadow" cx="47" cy="137" rx="68" ry="9" />
      <rect className="guide-housing-side" x="5" y="4" width="105" height="125" rx="20" />
      <rect className="guide-housing" width="100" height="125" rx="18" />
      <rect className="guide-battery-well" x="10" y="12" width="80" height="102" rx="10" />
      <rect className="guide-fuel guide-motion-drain" x="15" y={level.y} width="70" height={level.height} rx="7" />
      <rect className="guide-metal" x="33" y="-13" width="34" height="20" rx="5" />
      <path className="guide-fuel-symbol" d="M50 42Q27 70 30 78A20 20 0 0 0 70 78Q73 70 50 42Z" />
    </g>
    <Label x={175}>{m.lmu_setup_field_general_virtual_energy()}</Label><Label x={440}>{m.telemetry_fuel()}</Label>
  </g>;
}

function regen() {
  return <g><Disc x={160} /><Force x={285} y={145} rotate={-90} /><Battery charge />
    <Label x={160}>{m.lmu_guide_braking()}</Label><Label x={435}>{m.analyse_chart_ers_store()}</Label></g>;
}

function motorMap() {
  return <g><Battery x={90} charge={false} /><Force x={290} y={145} rotate={-90} />
    <g transform="translate(430 145)"><circle className="guide-disc-edge" r="57" /><circle className="guide-disc-face" r="50" />
      <g className="guide-motion-spin"><path className="guide-caliper" d="M-12 -32H12L32 -12V12L12 32H-12L-32 12V-12Z" /></g><circle className="guide-hub" r="14" /></g>
    <Label x={150}>{m.analyse_chart_ers_store()}</Label><Label x={430}>{m.lmu_guide_drivetrain()}</Label></g>;
}

function kerbLaunch() {
  return <g><Ground /><rect className="guide-warm" x="230" y="195" width="140" height="23" rx="8" /><Tyre x={300} motion="guide-motion-bounce" />
    <Force x={420} y={125} rotate={180} /><Label x={300}>{m.lmu_guide_suspension()}</Label></g>;
}

function hotPressures() {
  return <g><Ground /><Tyre x={190} motion="guide-motion-squash" />
    <rect className="guide-housing" x="385" y="70" width="28" height="110" rx="14" /><circle className="guide-housing" cx="399" cy="185" r="28" />
    <rect className="guide-warm guide-motion-temperature" x="393" y="85" width="12" height="100" rx="6" /><circle className="guide-warm" cx="399" cy="185" r="18" />
    <Force x={290} y={145} rotate={-90} small /><Label x={300}>{m.lmu_guide_load()}</Label></g>;
}

type Scene = (setting: Setting) => ReactNode;
const cornerScene = (line: CornerLine): Scene => () => <Corner {...line} />;
const rearWing: Scene = ({ high }) => <RearWing high={high} />;
const frontSplitter: Scene = ({ high }) => <FrontSplitter high={high} />;

const SCENES: ReadonlyMap<string, Scene> = new Map<string, Scene>([
  ["pressure", pressure],
  ["camber", camber],
  ["toe", toe],
  ["caster", caster],
  ["rearWing", rearWing],
  ["symptom:fastOver", rearWing],
  ["frontSplitter", frontSplitter],
  ["symptom:fastUnder", frontSplitter],
  ["rideHeight", rideHeight],
  ["springs", springs],
  ["antiRollBars", antiRollBars],
  ["dampers", dampers],
  ["bumpstops", bumpstops],
  ["symptom:bumpUnder", bumpstops],
  ["thirdSpring", thirdSpring],
  ["brakeBias", ({ high }) => brakeBalance(high, "")],
  ["brakeMigration", ({ high }) => brakeBalance(high, "guide-motion-balance")],
  ["symptom:hybridBrake", ({ high }) => brakeBalance(high, "guide-motion-balance")],
  ["brakePressure", brakePressure],
  ["brakeDucts", brakeDucts],
  ["symptom:coldTyres", coldTyres],
  ["diffPreload", preloadDifferential],
  ["diffPower", ({ high }) => torqueDifferential(high, m.lmu_setup_field_diff_power(), m.lmu_guide_rear())],
  ["diffCoast", ({ high }) => torqueDifferential(high, m.lmu_setup_field_diff_coast(), m.lmu_guide_rear(), 180)],
  ["frontDiff", frontDifferential],
  ["symptom:frontDiffEntry", frontDifferential],
  ["electronics", electronics],
  ["symptom:frontLock", frontLock],
  ["symptom:exitSpin", exitSpin],
  ["virtualEnergy", energyBudget],
  ["fuelRatio", energyBudget],
  ["symptom:energyShort", energyBudget],
  ["regen", regen],
  ["motorMap", motorMap],
  ["symptom:entryUnder", cornerScene(CORNER_LINES.entryUnder)],
  ["symptom:midUnder", cornerScene(CORNER_LINES.midUnder)],
  ["symptom:entrySnap", cornerScene(CORNER_LINES.entrySnap)],
  ["symptom:midOver", cornerScene(CORNER_LINES.midOver)],
  ["symptom:exitPush", cornerScene(CORNER_LINES.exitPush)],
  ["symptom:kerbLaunch", kerbLaunch],
  ["symptom:hotPressures", hotPressures],
]);

export function LmuGuideDrawing({ id, high, axle }: { id: string } & Setting) {
  const scene = SCENES.get(id);
  if (!scene) throw new Error(`Missing LMU guide illustration: ${id}`);
  return scene({ high, axle });
}
