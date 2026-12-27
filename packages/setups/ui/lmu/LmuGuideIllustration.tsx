import { useId, useState, type CSSProperties } from "react";
import { Pause, Play } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import "./lmu-guide-illustration.css";
import { getLmuGuideContent } from "./lmu-guide-content";
import { LmuGuideDrawing } from "./LmuGuideDrawing";

function Materials({ id }: { id: string }) {
  return <defs>
    <linearGradient id={`${id}-rubber`} className="guide-gradient-rubber" x1="0" x2="1">
      <stop /><stop offset=".28" /><stop offset=".48" /><stop offset="1" />
    </linearGradient>
    <linearGradient id={`${id}-metal`} className="guide-gradient-metal" x1="0" x2="1">
      <stop /><stop offset=".25" /><stop offset=".42" /><stop offset=".7" /><stop offset="1" />
    </linearGradient>
    <linearGradient id={`${id}-housing`} className="guide-gradient-housing" x1="0" y1="0" x2=".7" y2="1">
      <stop /><stop offset=".35" /><stop offset="1" />
    </linearGradient>
    <linearGradient id={`${id}-accent`} className="guide-gradient-accent" x1="0" y1="0" x2=".8" y2="1">
      <stop className="guide-gradient-accent-start" /><stop className="guide-gradient-accent-start" offset=".5" /><stop className="guide-gradient-accent-end" offset="1" />
    </linearGradient>
    <linearGradient id={`${id}-warm`} className="guide-gradient-warm" x1="0" y1="0" x2="1" y2="1">
      <stop /><stop offset=".55" /><stop offset="1" />
    </linearGradient>
    <radialGradient id={`${id}-disc`} className="guide-gradient-disc" cx=".38" cy=".3">
      <stop /><stop offset=".45" /><stop offset=".78" /><stop offset="1" />
    </radialGradient>
    <linearGradient id={`${id}-carbon`} className="guide-gradient-carbon" x1="0" y1="0" x2=".3" y2="1">
      <stop /><stop offset=".25" /><stop offset=".65" /><stop offset="1" />
    </linearGradient>
  </defs>;
}

const DIFFERENTIAL_TOPICS = new Set(["diffPreload", "diffPower", "diffCoast", "frontDiff", "symptom:frontDiffEntry"]);
const COMPARISON_TOPICS = new Set(["pressure", "camber", "toe", "caster", "rearWing", "frontSplitter", "rideHeight", "springs", "dampers", "brakeBias", "brakeDucts", "diffPreload", "diffPower", "diffCoast", "frontDiff"]);
const AXLE_PARAMETERS: Record<string, readonly [string, string]> = {
  rideHeight: ["rideHeightF", "rideHeightR"],
};

const DRIVING_LINE_TOPICS = new Set(["symptom:entryUnder", "symptom:entrySnap", "symptom:midUnder", "symptom:midOver", "symptom:exitPush"]);
const PAINTS = ["rubber", "metal", "housing", "accent", "warm", "disc", "carbon"];

type GuideParameter = ReturnType<typeof getLmuGuideContent>["parameters"][number];
interface GuidePanelProps {
  panelId: string;
  parameterId: string;
  title: string;
  description: string;
  parameter: GuideParameter | undefined;
  high: boolean;
  axle: "front" | "rear" | undefined;
}

function settingText({ parameter, high, title, description }: GuidePanelProps) {
  if (!parameter) return { settingLabel: title, effect: description, details: "" };
  const effect = (high ? parameter.up : parameter.down).effects[0];
  return { settingLabel: high ? parameter.upLabel : parameter.downLabel, effect, details: effect };
}

function SettingHeading({ axle, label }: { axle: GuidePanelProps["axle"]; label: string }) {
  return <h3 className="guide-setting-title">{axle && <>{axle === "front" ? m.lmu_guide_front() : m.lmu_guide_rear()} · </>}{label}</h3>;
}

function DrivingLineLegend({ title }: { title: string }) {
  return <div className="guide-legend">
    <span><i className="guide-legend-ideal" aria-hidden="true" />{m.track_map_racing_line()}</span>
    <span><i className="guide-legend-actual" aria-hidden="true" />{title}</span>
  </div>;
}

function GuidePanel(props: GuidePanelProps) {
  const { panelId, parameterId, title, description, parameter, high, axle } = props;
  const { settingLabel, effect, details } = settingText(props);
  const coupling = DIFFERENTIAL_TOPICS.has(parameterId) ? m.lmu_guide_diff_coupling() : "";
  const paints = Object.fromEntries(PAINTS.map(paint => [`--guide-${paint}-paint`, `url(#${panelId}-${paint})`])) as CSSProperties;
  return <figure className="guide-comparison-panel" data-setting={high ? "high" : "low"} style={paints}>
    {parameter && <SettingHeading axle={axle} label={settingLabel} />}
    <div className="guide-stage">
      <svg role="img" aria-labelledby={`${panelId}-title ${panelId}-description`} data-guide-illustration={parameterId} viewBox="0 0 600 280" className="guide-svg">
        <title id={`${panelId}-title`}>{axle ? parameter?.name : title} · {settingLabel}</title><desc id={`${panelId}-description`}>{description} {details} {coupling}</desc>
        <Materials id={panelId} />
        <LmuGuideDrawing id={parameterId} high={high} axle={axle} />
      </svg>
      {DRIVING_LINE_TOPICS.has(parameterId) && <DrivingLineLegend title={title} />}
    </div>
    {parameterId !== "springs" && <figcaption className="guide-caption">
      <div className="guide-takeaway">
        <span className="guide-takeaway-mark" aria-hidden="true" />
        <p className="guide-explanation">{effect}</p>
      </div>
      {coupling && <p className="guide-explanation mb-4">{coupling}</p>}
    </figcaption>}
  </figure>;
}

export function LmuGuideIllustration({ parameterId, title, description }: { parameterId: string; title: string; description: string }) {
  const id = useId();
  const [paused, setPaused] = useState(false);
  const parameters = getLmuGuideContent().parameters;
  const comparisonIds = COMPARISON_TOPICS.has(parameterId) ? AXLE_PARAMETERS[parameterId] ?? [parameterId === "springs" ? "springF" : parameterId] : [];
  const comparisons = comparisonIds.flatMap(id => {
    const parameter = parameters.find(item => item.id === id);
    return parameter ? [parameter] : [];
  });
  const panels = comparisons.length
    ? comparisons.flatMap((parameter, index) => [false, true].map(high => ({
        parameter, high, axle: AXLE_PARAMETERS[parameterId] ? index === 0 ? "front" as const : "rear" as const : undefined,
      })))
    : [{ parameter: undefined, high: false, axle: undefined }];
  return <div className="lmu-guide-illustration" data-paused={paused}>
    <div className={comparisons.length ? "guide-comparison-grid" : undefined}>
      {panels.map(({ parameter, high, axle }) => {
        const panelId = `${id}-${axle ?? "all"}-${high ? "high" : "low"}`;
        return <GuidePanel key={panelId} panelId={panelId} parameterId={parameterId} title={title} description={description} parameter={parameter} high={high} axle={axle} />;
      })}
    </div>
    <div className="guide-caption-footer text-app-subtext text-app-text-muted"><span>{m.lmu_guide_diagram_caption()}</span>
      <Button className="lmu-guide-motion-toggle text-app-subtext" variant="app-ghost" size="app-sm" aria-pressed={paused} onClick={() => setPaused(!paused)}>
        {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}{paused ? m.common_resume() : m.common_pause()}
      </Button>
    </div>
  </div>;
}
