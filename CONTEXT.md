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

## Drivers and identity

RaceIQ distinguishes the local person using the app from the person driving a car in a game. Personal activity is attributed to its driver, not merely to whichever Online account is signed in.


**Installation user**:
The one local person using this RaceIQ installation. Signing out does not change that person or remove their local activity; multiple local users and account switching are not supported.
_Avoid_: Selected profile, currently authenticated user

**Online account**:
A driver's Discord-linked RaceIQ Online identity. Authentication permits remote actions but does not change ownership of previously recorded activity.
_Avoid_: Active in-game driver

**In-game driver**:
The person controlling a game vehicle during an interval. The in-game driver can change during a shared-car session without changing the installation user.
_Avoid_: Player car, signed-in driver

**Game identity binding**:
An explicitly confirmed relationship between a local driver and an identity reported by a game. A matching display name alone is not that relationship.
_Avoid_: Discord-name match

**Driver stint**:
An interval during which the same in-game driver controls the car. One shared-car session can contain several driver stints.
_Avoid_: Whole session

**Self attribution**:
Evidence establishes that the installation user drove the interval or the whole lap in question.
_Avoid_: Recorded on my PC

**Other attribution**:
Evidence establishes that someone other than the installation user drove the interval. Other is not an invitation to credit that activity to a different Online account automatically.
_Avoid_: Unknown driver

**Unknown attribution**:
Evidence cannot establish who drove the interval. Unknown activity is not credited to the installation user or silently classified as Other.
_Avoid_: Assumed self

**Personal lap**:
A lap driven wholly by its attributed local driver. A mixed-driver or unknown-driver lap is shared-session context, not that driver's personal completed lap.
_Avoid_: Lap completed by my car

## Activity and summaries

**Original activity**:
A particular occurrence of a driver's recorded racing activity, distinct from any copy, import or reprocessed representation. Copies of the same original activity do not create additional personal activity.
_Avoid_: Local database row, recording file copy

**Local dashboard summary**:
Statistics for the installation user's personal local activity, using dashboard metric definitions and period views. Removing local activity can change this summary.
_Avoid_: Account-wide lifetime total

**Online lifetime profile**:
The public all-time aggregate of a driver's uniquely identified activity across devices. Synced contributions survive local deletion; a correction replaces the contribution for the same original activity.
_Avoid_: Latest device snapshot, sum of device totals

**Activity correction**:
A revised interpretation of the same original activity, which can increase or decrease its previously reported statistics without counting the activity again.
_Avoid_: New activity, local deletion

**Ambiguous activity identity**:
The relationship between a recording and an original activity cannot be established well enough to merge it safely across devices. It can remain visible locally without contributing to Online lifetime totals.
_Avoid_: Definitely unique, definitely duplicate

**Session classification**:
The game's distinction between race, practice, qualifying and unclassified activity. An unknown session classification is separate from unknown driver attribution.
_Avoid_: Driver ownership

## Sharing and delivery

**Recording sharing**:
Submission of eligible personal lap recordings for cloud validation and potential public competition. It is separate from sharing aggregate profile statistics or optional setups.
_Avoid_: Profile sync

**Profile sync**:
Automatic synchronization of the authenticated driver's eligible aggregate activity after current policy acceptance. It never transfers a Forza recording or setup, even though Forza statistics may contribute.
_Avoid_: Public lap sharing

**Upload acceptance**:
The remote service has acknowledged receipt of an upload. Acceptance does not establish lap validation or publication.
_Avoid_: Validated, published

**Publication**:
An eligible processed lap is visible in public competition. Stopping future recording sharing does not withdraw previously published laps.
_Avoid_: Uploaded

## Lap provenance and Community access

**Lap GUID**:
The globally unique identity of one original lap, preserved across its copies, imports, downloads and revised representations. It identifies the original; by itself it does not prove ownership or authenticity.
_Avoid_: Local row number, upload request key

**Lap provenance**:
The established relationship between an original lap, its source and its attributed driver. Downloading or copying a lap does not make the recipient its original driver.
_Avoid_: Claimed author label

**Community access**:
Eligibility to use the in-app Online lap times and replay integration as a signed-in participant with current policy acceptance and confirmed public lap sharing. Profile-statistics synchronization alone is not that participation.
_Avoid_: Any logged-in user, already published a lap

**Open Replay**:
Opening the exact selected community lap in local replay while preserving its original identity and driver attribution. It is not recording new personal activity or reauthoring the lap.
_Avoid_: New personal lap, generic leaderboard link

**Community validation**:
Best-effort checking and moderation of submitted laps and related results. A validated status does not guarantee accuracy, authenticity, correct attribution or freedom from tampering.
_Avoid_: Anti-cheat certificate, guaranteed authentic
