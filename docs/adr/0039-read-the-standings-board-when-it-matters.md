---
status: accepted
---
# Read the standings board in short checks, and at once when it matters

RaceIQ reads the in-game standings board of Forza Motorsport and AC Evo from the screen ([ADR 0038](0038-read-standings-from-the-screen.md)). Reading twice a second kept the capture open and a processor core partly busy for the whole race, although gaps change little within a few seconds. Reading only on a slow timer makes callouts and answers late.

While the reading conditions hold, the desktop app reads the board once every 5 seconds and closes the capture in between. RaceIQ also reads the board at once when the player's position changes, when a new lap starts, and when the driver asks the engineer a question.

- **One read decides:** a confident text in the right format is used at once. Until 1 January 2027 a second read had to confirm the first, which dropped the gaps whenever they changed quickly, for example with the player's car off the track. A misread that passes the checks is now shown until the next read. Only the end of a penalty needs two empty reads, so that one missed text never repeats the callout.
- **Backend decides when to read at once:** it has the telemetry and the driver's question. The desktop app holds a config request open, so the signal arrives without a delay and without fast polling.
- **A stored penalty needs more than one read:** race results keep a change of your penalty only after it was shown for 7 seconds, and with the lap where it first appeared. A penalty still waiting when the session ends is kept. Callouts stay on one read, because a wrong callout passes and a wrong result stays.
- **Callouts are decided when a read arrives.** A spoken gap comes from the read that caused the callout.

Alternatives not chosen:

- **Read all the time, twice a second:** the freshest values, but about five times as many reads.
- **Read only when asked:** the least work, but no gap trend and no penalty callouts.
- **Look for changes in the image first:** a test could not show that this catches every change.

Consequences:

- A new penalty can be announced up to about 5 seconds after it appears on the board, unless something else causes a read.
- A car that is no longer read disappears after 12 seconds instead of 3. A position change hides all cars at once, until the next accepted read.
