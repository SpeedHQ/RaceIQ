### Features

- Track maps and Replay now show a racing line on every Forza Motorsport, F1 25 and Automobilista 2 track and on Assetto Corsa EVO Time Attack and sprint routes, where the game doesn't provide one; the Tracks page map and Replay can switch to the generated racing line on tracks where the game provides its own, and the AI coach can measure your lap against it.
- Replay insights for Assetto Corsa Competizione, Assetto Corsa EVO and Forza Motorsport now flag laps where the car left the track, naming the corner and how long you were off.
- Replay for Assetto Corsa Competizione, Assetto Corsa EVO, Forza Motorsport, F1 25, Automobilista 2 and Le Mans Ultimate can show a personal racing line built from your own laps in that car, with marked brake and full-throttle points, a callout on the next one showing the target speeds and the time you lose there, and a target speed trace, plus a corner-by-corner comparison and a car profile showing the grip, braking and acceleration limits the line was built from.

### Fixes

- F1 25 braking and acceleration g-force now come from the right sensor axis instead of the car's vertical load.

### Internal

- UI screenshot captures moved out of the E2E suite into `apps/e2e/ui-screenshots/`, and PR screenshot comparisons now include the racing-line replay panels and generated line on track detail.
- Translation builds load their plugins from installed packages instead of a CDN and fail when any message is missing, so a network blip can no longer ship a client with blank text.
