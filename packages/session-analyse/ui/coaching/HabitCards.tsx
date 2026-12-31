import { DotNumber } from "@raceiq/client-ui/dot-number";
import { m } from "@raceiq/client-platform/messages";
import type { CSSProperties } from "react";
import { CARD_CLASS } from "../debrief/shared";
import type { CoachingModel, Habit } from "./coaching-model";
import { habitAmount, habitTip, habitTitle, type SpeedUnits } from "./coaching-text";

interface HabitsProps {
  model: CoachingModel;
  selectedCorner: number;
  onSelectCorner: (corner: number) => void;
}

function CornerButtons({ model, habit, selectedCorner, onSelectCorner, className }: HabitsProps & { habit: Habit; className: string }) {
  return habit.corners.map((corner) => {
    const { label } = model.corners[corner]!;
    return (
      <button key={corner} type="button" aria-pressed={corner === selectedCorner} aria-label={m.racing_line_select_corner({ corner: label })} onClick={() => onSelectCorner(corner)}
        className={`cursor-pointer rounded-full text-app-detail font-semibold text-app-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent aria-pressed:bg-app-text aria-pressed:text-app-bg pointer-coarse:min-h-11 ${className}`}>
        {label}
      </button>
    );
  });
}

export function HabitCards({ units, ...props }: HabitsProps & { units: SpeedUnits }) {
  const { habits } = props.model;
  if (habits.length === 0) {
    return (
      <section data-testid="coaching-no-habits" className={`${CARD_CLASS} px-5 py-4`}>
        <h2 className="text-app-title font-semibold text-app-text">{m.coaching_no_habits_title()}</h2>
        <p className="mt-1 text-app-subtext text-app-text-muted">{m.coaching_no_habits_hint()}</p>
      </section>
    );
  }
  return (
    <ul aria-label={m.coaching_habits()} style={{ "--habits": habits.length } as CSSProperties}
      className="grid shrink-0 grid-cols-1 gap-3.5 @xl/workspace:grid-cols-2 @4xl/workspace:grid-cols-[repeat(var(--habits),minmax(0,1fr))]">
      {habits.map((habit) => {
        const selected = habit.corners.includes(props.selectedCorner);
        const { value, unit } = habitAmount(habit, units);
        return (
          <li key={habit.id} data-testid="coaching-habit" data-habit={habit.id} data-selected={selected ? "" : undefined}
            className={`flex min-w-0 flex-col rounded-app-card px-4.5 py-3.5 ${selected ? "bg-app-selected" : "bg-app-card"}`}>
            <h2 className="text-app-title leading-snug font-semibold tracking-tight text-app-text">{habitTitle(habit.id)}</h2>
            <p className="mt-0.5 mb-2.5 text-app-subtext text-app-text-muted @4xl/workspace:group-data-[chat-open]/review:hidden">{habitTip(habit)}</p>
            <p className="mt-auto flex flex-wrap items-end gap-x-1.5 gap-y-1 text-app-subtext text-app-text-muted">
              <DotNumber value={value} className="text-[1.625rem] text-app-text" />
              <span>{unit}</span>
            </p>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              <CornerButtons {...props} habit={habit} className={`min-h-8 min-w-[42px] px-2 ${selected ? "bg-app-card hover:bg-app-card-raised" : "bg-app-card-raised hover:bg-app-selected"}`} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** The habits as one row of pills, for the top of the 3D scene. */
export function HabitPills(props: HabitsProps) {
  if (props.model.habits.length === 0) return null;
  return (
    <ul aria-label={m.coaching_habits()} className="flex flex-wrap gap-1.5">
      {props.model.habits.map((habit) => {
        const selected = habit.corners.includes(props.selectedCorner);
        return (
          <li key={habit.id} data-habit={habit.id} className={`flex min-h-10 items-center gap-0.5 rounded-full py-[3px] pr-[5px] pl-3.5 text-app-subtext ${selected ? "bg-app-selected font-semibold text-app-text" : "bg-app-card font-medium text-app-text-muted"}`}>
            <span className="mr-1">{habitTitle(habit.id)}</span>
            <CornerButtons {...props} habit={habit} className="min-h-8 min-w-9 px-1.5 hover:bg-app-card-raised" />
          </li>
        );
      })}
    </ul>
  );
}
