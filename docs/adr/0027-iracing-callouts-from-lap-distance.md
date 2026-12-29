---
status: accepted
---
# iRacing traffic callouts use lap distance

iRacing publishes no opponent world positions, so the position-based multiclass detector could never run for it.
It does publish each car's lap fraction. The Race Engineer now derives separation along the lap from that fraction
and compares classes by their best laps, as Crew Chief does.

Lap distance cannot tell left from right, so side-by-side calls stay on iRacing's own left/right reading.
Positions are not synthesised from the track map, because that would present an estimate as native telemetry.

Plan: [iRacing Race Engineer parity](../plans/iracing-race-engineer-parity-plan.md)
