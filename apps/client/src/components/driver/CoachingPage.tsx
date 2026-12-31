import * as m from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import type { DriverTrait, DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";
import { findingLine } from "./finding-text";
import { changeText, changeTone, formatNumber, TONE_TEXT, traitName } from "./format";
import { HABIT_COLUMNS, HabitCard, HabitColumn } from "./HabitCard";
import { ProfileCard } from "./ProfileCard";
import { emptyWeeksText, missingScoreText, weekGapText, weeksSummary, WHAT_LOWERS } from "./trait-text";
import { WeeklyChart } from "./WeeklyChart";

const MAX_HABITS = 3;

interface CoachingProps {
  gameName: string;
  gameRoute: string;
}

function ScoreHistory({ trait, gameName }: { trait: DriverTrait; gameName: string }) {
  const { score } = trait.current;
  const supported = trait.unavailableReason !== "unsupported-by-game";
  return (
    <div className="grid gap-x-7 gap-y-4 @min-[640px]/coaching:grid-cols-[minmax(0,1fr)_minmax(0,1.45fr)]">
      <div className="min-w-0">
        <h2 className="text-app-visualization-emphasis leading-tight font-semibold tracking-tight text-app-text">{traitName(trait.id)}</h2>
        <div className="mt-3.5 flex items-end gap-3">
          <DotNumber value={score === null ? "—" : formatNumber(score)} className="text-logbook-figure leading-none text-app-text" />
          <p className="leading-tight text-app-text-muted">
            {score === null ? (
              m.driver_not_scored()
            ) : (
              <>
                {m.driver_of_100()}
                <span className={`block ${TONE_TEXT[changeTone(trait)]}`}>{changeText(trait.delta)}</span>
              </>
            )}
          </p>
        </div>
        <h3 className="mt-3.5 text-app-detail text-app-text-muted">{m.driver_what_lowers_it()}</h3>
        <p className="mt-0.5 text-pretty text-app-text-secondary">{WHAT_LOWERS[trait.id]()}</p>
      </div>
      <WeeklyChart
        weeks={trait.weeks.map(({ from, score: value }) => ({ from, value }))}
        best="highest"
        minRange={1}
        showScale
        caption={supported && weekGapText(trait)}
        summary={weeksSummary(trait)}
        empty={supported ? emptyWeeksText(trait, gameName) : m.driver_not_in_this_game()}
      />
    </div>
  );
}

function NoHabits({ trait, gameName }: { trait: DriverTrait; gameName: string }) {
  const supported = trait.unavailableReason !== "unsupported-by-game";
  const text = !supported ? missingScoreText(trait, gameName) : trait.current.score === null ? m.driver_habits_show_here() : m.driver_faults_none();
  return (
    <div className="mt-3 border-t border-app-border pt-3">
      <p className="text-app-title text-app-text-secondary">{text}</p>
      {supported && trait.current.score === null && (
        <div className={HABIT_COLUMNS}>
          {[m.driver_how_often(), m.driver_what_it_does(), m.driver_practise(), m.driver_how_you_know()].map((title) => <HabitColumn key={title} title={title}><p className="text-app-text-muted">—</p></HabitColumn>)}
        </div>
      )}
    </div>
  );
}

function TraitPage({ trait, gameName, gameRoute }: CoachingProps & { trait: DriverTrait }) {
  const habits = trait.findings.slice(0, MAX_HABITS);
  const others = trait.findings.slice(MAX_HABITS);
  return (
    <>
      <ScoreHistory trait={trait} gameName={gameName} />
      {habits.length === 0 ? (
        <NoHabits trait={trait} gameName={gameName} />
      ) : (
        <ul aria-label={m.driver_habits()}>
          {habits.map((finding) => <HabitCard key={finding.id} finding={finding} score={trait.current.score} gameRoute={gameRoute} />)}
        </ul>
      )}
      {others.length > 0 && (
        <div className="mt-3 border-t border-app-border pt-3">
          <h3 className="text-app-detail text-app-text-muted">{m.driver_also_found()}</h3>
          <ul aria-label={m.driver_also_found()} className="mt-1 space-y-1 tabular-nums">
            {others.map((finding) => <li key={finding.id} className={finding.judged ? "text-app-text-secondary" : "text-app-text-muted"}>{findingLine(finding)}</li>)}
          </ul>
        </div>
      )}
    </>
  );
}

/** Every trait is laid out in the same place, so the card is as high as the longest one and choosing another moves nothing. */
export function CoachingPage({ traits, chosen, ...page }: CoachingProps & { traits: DriverTrait[] | null; chosen: DriverTraitId | null }) {
  return (
    <ProfileCard className="@container/coaching @min-[768px]/workspace:col-start-2 @min-[768px]/workspace:row-span-2 @min-[768px]/workspace:row-start-1">
      {traits ? (
        <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)]">
          {traits.map((trait) => (
            <div key={trait.id} data-trait={trait.id} inert={trait.id !== chosen} aria-hidden={trait.id !== chosen} className={`min-w-0 [grid-area:1/1] ${trait.id === chosen ? "" : "invisible"}`}>
              <TraitPage trait={trait} {...page} />
            </div>
          ))}
        </div>
      ) : (
        <p role="status" className="m-auto py-10 text-app-text-muted">{m.driver_loading_measured_profile()}</p>
      )}
    </ProfileCard>
  );
}
