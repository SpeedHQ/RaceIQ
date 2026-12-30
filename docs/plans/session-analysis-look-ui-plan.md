# Session analysis: UI plan

Approved designs: Analyse, Single lap and Coaching ("5 with track", with a full-page 3D view). Time loss is still being designed and is not part of this plan. UI only: no route, API or storage change. Page language: [DESIGN.md](../../apps/client/DESIGN.md).

Charts keep their colors, lines, hatching and scales. Only their size and position may change.

## Behavior

- **S1 Header.** Debrief, Coaching, Time loss and Analyse share one header: round back button, track name with the car beside it, the views as one pill group, and an "AI chat" button. Lap selection and replay controls stay where a view has them today.
- **S2 AI chat.** The button opens the existing chat panel on the right, about the focus lap of the session. Wide pages shrink beside it, narrow ones are overlaid. Escape and the close button close it and return focus.
- **S3 Habits.** Coaching opens with up to five habit cards: Braking too early, Slowing down too much, Braking too late, Running off the track, Late on the throttle. Each has one line of advice, the average in meters or speed in dot digits, and its corners as buttons. Habits without corners are left out. The most costly habit is selected first.
- **S4 Habit rules.** Computed from the lap and the suggested line that Coaching already loads. A corner belongs to one habit, its most costly one. Differences under 5 m or 5 km/h count as right. Braking 20 m or more too early advises moving the point 10 m per lap. Advice never shows seconds.
- **S5 Coaching map.** 2D draws the real road with its edges, the driver's line, the suggested line in its brake and throttle colors, and a checkered start line instead of the arrow. The selected corner shows Brake here, the target speed and Full throttle here, with the driver's own points when they differ. A switch shows the corner or the whole lap.
- **S6 Corner advice.** A card gives the reason and three "Next lap" steps, each marked right or to change, and the last two laps as a table. The speed, braking and acceleration charts stay below the map, without the time difference.
- **S7 Coaching in 3D.** The 3D switch gives the page to a scene with the habits on top, the advice at the right and playback at the bottom. Cameras: Corner, Drive, Whole lap. Gates across the road mark the brake and throttle points, the driver's own in gray. Height comes from the lap when the game records it.
- **S8 Cars.** Drive shows the driver's car and a see-through target car, using the app's model for that car and the GT3 model where there is none. Both speeds and pedal states show during playback.
- **S9 Scenery.** The scene loads the installed game's track scenery through the same source as Replay when it exists, and respects the scenery setting. Otherwise it keeps the plain road and ground. A failed load never blocks the scene.
- **S10 Analyse.** The track map and the findings stay in view on the left, with a switch between issues and detector findings. The charts and ledgers scroll on the right as cards.
- **S11 Single lap.** The 3D and track scene sits at the left directly on the black page, without a card. The right side holds the current panels as switchable views. Playback, picker and AI entry keep working.
- **S12 Narrow pages.** One column, no sideways page scroll, map before charts.

## Edge cases

| Case | Expected | Covers |
|---|---|---|
| Game without Coaching support | The tab is hidden, as today | S1 |
| No suggested line, or it is still loading | Today's empty and loading states in the new cards | S3, S5 |
| No habit found | One card says there is nothing to fix; the map and corners stay | S3 |
| Corner without a brake or throttle point | That step and its marker are left out | S4, S5 |
| Lap leaves the road in a corner | "Running off the track" wins over other habits | S4 |
| Game without height data | Flat road | S7 |
| WebGL missing or lost | Message with a way back to 2D | S7 |
| Reduced motion | The camera jumps; playback starts only on request | S7 |
| Model or scenery fails to load | Simple marker, plain ground | S8, S9 |
| AI not set up | The chat's own setup state | S2 |
| Leaving 3D or the page | Renderer, workers and scenery stream are released | S7, S9 |

## Ownership

| Slice | Files |
|---|---|
| Coaching page (S1–S6) | `packages/session-analyse/ui/`: `SessionReviewLayout.tsx`, `SessionAnalysePage.tsx`, `AnalyseRoute.tsx`, `session-routes.tsx`, `CoachingView.tsx`, `RacingLineTrendPanel.tsx`, new `coaching/`, and in `review/track-focus/` `CoachingTrackMap.tsx`, `CoachingTraceChart.tsx`, `racing-line-map.tsx`; `apps/client/src/routes/$gameid/sessions/$sessionId/analyse*`; their tests |
| Coaching 3D (S7–S9) | `review/track-focus/Coaching3DScene.tsx`, new `coaching-3d/`, additions to `packages/scene-3d/src/`, `package.json` of session-analyse; its tests |
| Analyse and Single lap (S10–S11) | `TrackView.tsx`, `IssuesView.tsx`, the other files of `review/` and `review/track-focus/`, `apps/client/src/components/analyse/`; their tests |
| Main session | Messages in every locale, release note, DESIGN.md, checks, browser verification, commits |

The Coaching page slice owns `ui/coaching/coaching-model.ts`, which both Coaching slices use:

```ts
export type HabitId = "brake-early" | "over-slow" | "brake-late" | "off-track" | "throttle-late";
export interface CornerAdvice {
  corner: number;           // index in the racing line's corner list
  label: string;            // "T1"
  habit: HabitId | null;
  brake: { target: number | null; yours: number | null };      // lap distance, meters
  minSpeed: { target: number | null; yours: number | null };   // km/h
  apexDistance: number;
  throttle: { target: number | null; yours: number | null };   // lap distance, meters
}
export interface Habit { id: HabitId; average: number; corners: number[] }  // meters, km/h, or corner count
export interface CoachingModel { corners: CornerAdvice[]; habits: Habit[] }
```

`Coaching3DScene` takes `{ gameId, trackId, carId, lapId, racingLine, boundaries, model, selectedCorner, onSelectCorner, onExit, habits: ReactNode, advice: ReactNode }`.

## Tests

Unit tests in the owning package cover the habit rules, habit and corner selection, the 2D and 3D switch, missing data, and the switches of Analyse and Single lap. The main session checks S1 to S12 in the running app at 1440, 1000 and 390, and runs the existing browser journeys of session-analyse and lap analysis. No new browser journey.

Ownership addition: the Analyse and Single lap slice also owns the workspace layout files in `packages/lap-replay/ui` (`SpectateWorkspace`, `WorkspaceDock`, `WorkspaceHeader`, `WorkspacePanelSection`, `SpectateView`, `SingleReplaySession`, `SpectateInputs`, `SpectatePlayback`, `SpectateFocusToolbar`, `SpectateSceneToolbar`) and their unit tests. The new layout is opt-in for Single lap; Compare's Spectate and the other replays keep their current look.
