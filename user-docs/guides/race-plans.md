# Race plans

RaceIQ suggests pit strategies that finish your race in the least total time, using the laps you have already driven.

## Generate a plan

1. Open **Race strategy** for your game and pick or create a plan for the car and track.
2. Set the race length, tank capacity and reserve.
3. Optional: set **Minimum pit stops** and **Maximum pit stops** if the race has mandatory or limited stops.
4. Optional: choose **Expected conditions**. Leave it on **Default from weather** to use the plan's weather; during a live session in F1 25, ACC or Le Mans Ultimate, RaceIQ follows the game's rain forecast.
5. Select **Generate race plan**.

RaceIQ lists **Strategy options**, tagged:

- **Recommended** — the option RaceIQ is most confident is fastest.
- **Fastest** — the lowest projected race time, even when the gain is small.
- **Fewest stops** — the option with the fewest pit visits.

Each option shows its projected race time, its uncertainty, the laps each stint covers and the window of laps where each stop still works. Pick one, review it, then save.

## How good is the estimate?

Open **Pace evidence** to see what RaceIQ has learned for this car and track: lap pace on each tire compound and track condition, and how much time a pit stop costs.

- Pace is learned from clean, valid laps. Laps with damage are left out.
- With fewer than five clean laps on a compound, that compound is marked low confidence.
- If you have no clean laps yet, RaceIQ shows a plan with the fewest stops and no race-time estimate. Drive a few clean laps on each compound you might use, then generate again.

## Automatic plan

In an Assetto Corsa Evo race with no plan selected, RaceIQ creates one for you. It is for AC Evo only.

1. Start the race. The live race plan card shows **Automatic plan** and which laps it is still waiting for.
2. After you complete enough laps, a plan appears with an **Auto** badge. It updates each lap until it has 3 measured laps, then it stops changing. If tyre wear is off in the game, the plan uses fuel only.
3. Select **Keep plan** to save it to your plans and make it the plan for this car and track. The **Auto** badge goes away.
4. Select **Choose plan** to use one of your own plans instead. A plan you select always wins over the automatic one.

If you already selected a plan before the race, RaceIQ uses yours and does not create another. Automatic plans are created in races only, not in practice or other session types.

To turn this off, go to **Settings → Games** and switch off **Automatic race plan**.

## Pit-time fallbacks

Until RaceIQ has measured your pit stops on a track, it uses the values in **Settings → Games → Pit-time fallbacks**. Enter seconds for:

- **Pit-lane loss (s)** — time lost driving through the pit lane.
- **Service base (s)** — time stationary for any stop.
- **Fuel seconds per unit**, **Tyre change seconds** and **Energy seconds per full refill** — extra service time.

Once stops are measured, the plan shows **Pit time measured** instead of **Pit time from settings**.

## Troubleshooting

- **No stops suggested in a long race** — check the tank capacity and reserve; RaceIQ only adds a stop when fuel, energy, tires or the minimum stop rule needs one, or when it is faster.
- **The plan cannot meet the maximum pit stops** — RaceIQ names what needs the extra stop. Raise the maximum, or lower fuel use or tire wear.
- **Wet tires are not offered** — wet compounds are only used when the expected conditions are damp or wetter.
