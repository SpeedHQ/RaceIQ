# RaceIQ

Racing telemetry analysis for drivers: live dashboards, lap analysis, and race strategy across supported sims.

## Race strategy

**Race plan**:
The driver's saved intent for a race: total length, stints, compounds, fuel, and planned tyre changes.
_Avoid_: Strategy (when meaning the saved plan)

**Stint**:
The running between two pit stops (or race start/finish and a pit stop). Plans are made of stints.
_Avoid_: Run, segment

**Measurement segment**:
A stretch of telemetry with consistent conditions, used to measure fuel, tyre and energy rates. Splits at every pit stop but also at weather changes, telemetry gaps, rewinds and configuration changes, so it is not a stint.
_Avoid_: Stint (when meaning a measurement span)

**Pit stop**:
A pit-lane visit where the car is serviced: fuel added, tyres changed, or energy refilled. A drive-through or aborted entry is not a pit stop.
_Avoid_: Pit visit, box (when meaning a serviced stop)

**Planned stop lap**:
The lap on which a stint in the race plan ends.

**Off plan**:
A departure from the race plan during a session: a pit stop more than one lap from its planned stop lap, a skipped or extra pit stop, fitted tyres that differ from the plan (checked per wheel; compound only in sims that report it), or a plan that can no longer reach the finish. Going off plan creates a replacement plan.
_Avoid_: Deviation

**Replacement plan**:
A new race plan created automatically during a session the moment the driver goes off plan. It keeps what was actually driven, plans the rest of the race from the car's current state, and becomes the session's plan. The original plan is left as the driver saved it; a session has at most one replacement plan.
_Avoid_: Auto plan, live plan

**Re-anchored plan**:
The remaining stints shifted so they start from the actual pit stop lap, keeping planned stint lengths; the final stint absorbs the difference. Used only when a stop is within one lap of plan.
_Avoid_: Shifted plan

**Recalculated plan**:
A fresh plan for the remaining race, built during the session after each lap and pit stop from the lap pace model and the car's current state. Shown live instead of the re-anchored plan when it projects a finish faster by more than the projection margin, or when the re-anchored plan is no longer feasible. Not the planner's Recalculate action, which rebuilds a saved plan from recent sessions.

**Feasible plan**:
A plan that reaches the finish without fuel, energy or any tyre crossing its reserve or cliff limit, and without a compound unsuited to a stint's expected conditions. Feasibility always outranks speed.

**Lap pace model**:
Expected lap time for a car and track given compound, wetness bucket, tyre wear and fuel load, learned from the driver's past clean laps.

**Wetness bucket**:
The track condition a lap was driven in: dry, damp, wet or very wet. Sims that report no wetness use a single "conditions unknown" bucket.
_Avoid_: Weather (when meaning track condition)

**Expected conditions**:
The wetness bucket a plan assumes for each stint, taken from the sim's forecast where available, otherwise entered by the driver.
_Avoid_: Forecast (when the driver entered it)

**Pit loss**:
Total time a pit stop costs compared with racing laps: pit-lane loss plus service time.

**Pit-lane loss**:
Time lost driving through the pit lane instead of the racing line, excluding the stationary stop.

**Service time**:
Time stationary in the pit box while fuel, tyres or energy are serviced; grows with fuel added and tyre changes.

**Projected race time**:
Estimated time to finish the race under a plan: stint lap times, including tyre degradation, plus pit loss for every stop. For timed races, the plan covering the most laps wins first.

**Minimum pit stops** / **Maximum pit stops**:
Optional race rules on a plan: the fewest and the most pit stops the race format allows. Every strategy option and every plan created live stays within them.
_Avoid_: Mandatory stops

**In-lap loss**:
Time the lap entering the pits takes beyond a normal racing lap of the same stint.

**Out-lap loss**:
Time the lap leaving the pits takes beyond a normal racing lap, including cold or new tyres. In-lap loss plus out-lap loss is the pit loss of that stop.

**Strategy option**:
One of the few plans the planner offers for a race, each a different pit strategy: a different number of stops or a different set of tyre compounds. The driver picks one to become the race plan.
_Avoid_: Alternative, candidate

**Drive-through** / **Stop-go**:
A pass through the pit lane with no service, moving throughout or standing still. A penalty pass, never a pit stop: it does not count as a stop and never changes the plan.

**Damage cost**:
Seconds per lap the car loses to damage the sim reports, measured against its expected pace. Shown with the cost to the flag and the time a repair would take.

**Strategy snapshot**:
The one published record of everything the strategy knows about a session: plan, stops, pit-lane entries, lap-loss measurements, tyre changes, damage and pace evidence. The UI and the race engineer read the same snapshot.

**Strategy event**:
One recorded thing race strategy did or noticed during a race, such as a new race plan created, the driver going off plan, a pit stop, a penalty pass or damage. Listed for the driver and sent to the race engineer, which decides what to call out.
