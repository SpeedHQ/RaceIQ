---
status: accepted
---
# Read the standings board in short checks, and at once when it matters

RaceIQ reads the in-game standings board of Forza Motorsport and AC Evo from the screen ([ADR 0038](0038-read-standings-from-the-screen.md)). Reading twice a second kept the capture open and a processor core partly busy for the whole race, although gaps change little within a few seconds. Reading only on a slow timer makes callouts and answers late.

While the reading conditions hold, the desktop app reads the board twice every 5 seconds, a quarter of a second apart, and closes the capture in between. RaceIQ also reads the board at once when the player's position changes, when a new lap starts, and when the driver asks the engineer a question.

- **Two reads for each check:** one read can confirm the other, so names, penalties and unusual gaps do not wait another 5 seconds.
- **Backend decides when to read at once:** it has the telemetry and the driver's question. The desktop app holds a config request open, so the signal arrives without a delay and without fast polling.
- **Callouts are decided when a read arrives.** A spoken gap comes from the read that caused the callout.

Alternatives not chosen:

- **Read all the time, twice a second:** the freshest values, but about five times as many reads.
- **Read only when asked:** the least work, but no gap trend and no penalty callouts.
- **Look for changes in the image first:** a test could not show that this catches every change.

Consequences:

- A new penalty can be announced up to about 5 seconds after it appears on the board, unless something else causes a read.
- A car that is no longer read disappears after 12 seconds instead of 3. A position change hides all cars at once, until the next accepted read.
