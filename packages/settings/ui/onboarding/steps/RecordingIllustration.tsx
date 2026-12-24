const TRACK = "M62 128 L28 128 C12 128 8 116 14 104 L30 72 C36 60 24 54 20 44 C14 28 26 16 42 18 L96 26 C114 29 118 46 106 56 L84 72 C74 80 80 90 92 92 C112 96 116 128 94 128 Z";
const SPEED = "M154 52 L168 44 C173 44 174 68 181 68 C189 68 192 50 200 50 C205 50 206 64 214 64 C222 64 232 44 250 43 C256 43 257 67 264 67 C270 67 271 58 276 58 C281 58 282 70 290 70 C300 70 306 56 316 52";
const THROTTLE = "M154 80 H168 L171 98 H181 L188 80 H200 L203 98 H212 L219 80 H250 L253 98 H264 L269 86 H275 L278 98 H290 L298 80 H316";
const BRAKE = "M154 124 H167 L169 108 H174 L180 124 H199 L201 112 H206 L211 124 H249 L251 108 H257 L263 124 H275 L277 110 H283 L289 124 H316";
const SAVED_LAP_SLOTS = [18, 58, 98];

function SavedLap({ y }: { y: number }) {
  return (
    <g transform={`translate(352 ${y})`}>
      <rect width="80" height="34" rx="7" className="fill-app-surface-alt stroke-app-border-input" />
      <path d="M10 21 L15 13 C18 13 18 25 22 25 C27 25 27 14 32 14 C36 14 36 24 41 24 C45 24 46 16 50 15" strokeWidth="1.75" className="stroke-app-accent" />
      <circle cx="65" cy="17" r="7" className="fill-status-success/15 stroke-status-success" />
      <path d="M62 17 L64.5 19.5 L68.5 14.5" strokeWidth="1.5" className="stroke-status-success" />
    </g>
  );
}

export function RecordingIllustration() {
  return (
    <svg aria-hidden="true" data-slot="recording-illustration" viewBox="0 0 440 150" fill="none" strokeLinecap="round" strokeLinejoin="round" className="mb-6 h-auto w-full max-w-md">
      <defs>
        <clipPath id="recording-trace-reveal">
          <rect x="152" y="36" width="166" height="94" className="motion-safe:animate-[recordingReveal_7s_linear_infinite]" />
        </clipPath>
      </defs>

      <path d={TRACK} strokeWidth="9" className="stroke-app-border" />
      <path d={TRACK} strokeWidth="6" className="stroke-app-surface-alt" />
      <path d={TRACK} pathLength="1" strokeWidth="2.5" strokeDasharray="1" className="stroke-app-accent motion-safe:animate-[recordingTrail_7s_linear_infinite]" />
      <path d="M62 122 V134" strokeWidth="2" className="stroke-app-text" />
      <g style={{ offsetPath: `path("${TRACK}")`, offsetRotate: "0deg" }} className="motion-safe:animate-[recordingCar_7s_linear_infinite]">
        <circle r="9" className="fill-app-accent/25" />
        <circle r="4.5" strokeWidth="1.5" className="fill-app-accent stroke-app-text" />
      </g>

      <path d="M122 75 H138 M332 75 H348" strokeWidth="1.5" strokeDasharray="2 4" className="stroke-app-text-dim motion-safe:animate-[recordingFlow_0.8s_linear_infinite]" />

      <rect x="142" y="14" width="186" height="122" rx="10" className="fill-app-accent/5 stroke-app-accent/40" />
      <circle cx="156" cy="27" r="3.5" className="fill-status-danger motion-safe:animate-pulse" />
      <path d="M154 76 H316 M154 103 H316" className="stroke-app-border" />
      <g className="motion-safe:animate-[recordingFade_7s_linear_infinite]">
        <g strokeWidth="2" clipPath="url(#recording-trace-reveal)">
          <path d={SPEED} className="stroke-app-accent" />
          <path d={THROTTLE} className="stroke-status-success" />
          <path d={BRAKE} className="stroke-status-danger" />
        </g>
        <path d="M154 38 V128" className="stroke-app-text-secondary opacity-0 motion-safe:animate-[recordingPlayhead_7s_linear_infinite]" />
      </g>

      {SAVED_LAP_SLOTS.map((y, index) => (
        <g key={y} className={index === SAVED_LAP_SLOTS.length - 1 ? "motion-safe:animate-[recordingLapLeave_7s_ease-in-out_infinite]" : "motion-safe:animate-[recordingLapShift_7s_ease-in-out_infinite]"}>
          <SavedLap y={y} />
        </g>
      ))}
      <g className="opacity-0 motion-safe:animate-[recordingLapSave_7s_ease-in-out_infinite]">
        <SavedLap y={SAVED_LAP_SLOTS[0]} />
      </g>
    </svg>
  );
}
