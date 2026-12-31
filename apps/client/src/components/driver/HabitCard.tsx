import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import * as m from "@raceiq/client-platform/messages";
import type { DriverTraitFinding } from "@raceiq/shared/racing/driver-profile/overview";
import { FOCUS } from "../logbook/styles";
import { FINDING_ADVICE } from "./finding-advice";
import { goalText, rateChange, rateText, stintText, workedText } from "./finding-text";
import { formatNumber, TONE_TEXT } from "./format";

export function HabitColumn({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <h4 className="mb-1 text-app-detail text-app-text-muted">{title}</h4>
      {children}
    </div>
  );
}

export const HABIT_COLUMNS = "mt-2.5 grid gap-x-7 gap-y-3.5 @min-[520px]/coaching:grid-cols-[1fr_1.25fr] @min-[860px]/coaching:grid-cols-[1.1fr_1fr_1.35fr_1fr]";
const SHORT_COLUMNS = "mt-2.5 grid gap-x-7 gap-y-3.5 @min-[520px]/coaching:grid-cols-[1fr_1.25fr] @min-[860px]/coaching:grid-cols-[1.1fr_3.5fr]";

const WHOLE_LAP = { cursor: undefined, viz: undefined, ai: undefined, view: undefined, opponentLap: undefined, opponentRevision: undefined, opponentRefInvalid: undefined };

function ExampleLink({ finding, gameRoute }: { finding: DriverTraitFinding; gameRoute: string }) {
  const { sessionId, lapId } = finding.example;
  const params = { gameid: gameRoute.slice(1), sessionId: String(sessionId) };
  const name = FINDING_ADVICE[finding.id].name();
  const className = `ml-auto text-app-detail whitespace-nowrap text-app-text-secondary underline decoration-app-border-hover underline-offset-[3px] hover:text-app-text pointer-coarse:leading-[44px] ${FOCUS}`;
  if (lapId !== null) {
    const label = m.driver_example_lap();
    return <Link to="/$gameid/sessions/$sessionId/replay/$lapId" params={{ ...params, lapId: String(lapId) }} search={WHOLE_LAP} aria-label={`${label}: ${name}`} className={className}>{label}</Link>;
  }
  const label = finding.kind === "count" && finding.unit === "races" ? m.driver_example_race() : m.driver_example_session();
  return <Link to="/$gameid/sessions/$sessionId/analyse" params={params} aria-label={`${label}: ${name}`} className={className}>{label}</Link>;
}

function HowOften({ finding }: { finding: DriverTraitFinding }) {
  const change = rateChange(finding);
  return (
    <HabitColumn title={m.driver_how_often()}>
      <p className="font-semibold tabular-nums text-app-text">{rateText(finding)}</p>
      {change && <p className={`tabular-nums ${TONE_TEXT[change.tone]}`}>{change.text}</p>}
      {finding.kind === "count" && finding.medianTimeLossS !== null && <p className="tabular-nums text-app-text-muted">{m.driver_fault_time_lost({ seconds: formatNumber(finding.medianTimeLossS, 2) })}</p>}
      {finding.kind === "count" && finding.stint && <p className="tabular-nums text-app-text-muted">{stintText(finding.stint)}</p>}
    </HabitColumn>
  );
}

export function HabitCard({ finding, score, gameRoute }: { finding: DriverTraitFinding; score: number | null; gameRoute: string }) {
  const advice = FINDING_ADVICE[finding.id];
  return (
    <li className="mt-3 border-t border-app-border pt-3">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
        <h3 className="text-app-heading font-semibold text-app-text">{advice.name()}</h3>
        {!finding.affectsScore && <span className="text-app-text-muted">{m.driver_does_not_change_score()}</span>}
        <ExampleLink finding={finding} gameRoute={gameRoute} />
      </div>
      <p className="mt-0.5 text-app-title leading-snug font-semibold tracking-tight text-balance text-app-text">{advice.do()}</p>
      <p className="mt-0.5 text-pretty text-app-text-secondary">{advice.how()}</p>
      <div className={finding.affectsScore ? HABIT_COLUMNS : SHORT_COLUMNS}>
        <HowOften finding={finding} />
        {finding.affectsScore && <HabitColumn title={m.driver_what_it_does()}><p>{advice.car()}</p></HabitColumn>}
        <HabitColumn title={m.driver_practise()}>
          <p>{advice.run()}</p>
          <p className="mt-1"><span className="text-app-text-muted">{m.driver_target()}</span> {goalText(finding)}</p>
        </HabitColumn>
        {finding.affectsScore && <HabitColumn title={m.driver_how_you_know()}><p>{workedText(finding, score)}</p></HabitColumn>}
      </div>
    </li>
  );
}
