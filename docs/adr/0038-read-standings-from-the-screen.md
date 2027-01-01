---
status: accepted
---
# Read standings from the screen

## Context

Forza Motorsport telemetry reports the player's position and nothing about other cars, so the Race Engineer cannot give gaps. AC Evo reports the gaps to the nearest cars on track, but not their names, race positions or penalties. The in-game standings boards show all of these.

## Decision

Capture the game window in the desktop shell, read the board there with two small local text recognition models from PaddleOCR, and send only the text to the backend. The backend checks each read against telemetry before the Race Engineer can use it. Telemetry wins where both have a value. The feature is off by default for each game.

Reading in the shell keeps images in the process that captured them. Checking in the backend keeps the rules next to the telemetry they depend on.

The driver places the board area in a native window over the running game, opened with **Edit window** in the dashboard. It exists only while editing. Capture, the native window and the loading of the text recognition library are the only parts that differ per operating system, so another system can be added without changing the rest.

Forza Motorsport telemetry has no race length either, so the shell also reads the lap counter at the top right of the window. It opens at its usual place, and the driver can move its box in the edit window. The same box covers the time left that practice shows beside the lap. The backend accepts the length when two reads agree and the current lap matches telemetry. A third box covers the letter of the fitted tires. The race length, the compound and the driver's own penalty are [recorded at the end of each Forza frame](../architecture/telemetry-recording.md#forza-values-read-from-the-screen), so laps and race results keep them after reprocessing. They do not change tire temperature limits or tuning advice. The values travel as `screenTotalLaps`, `screenPracticeTimeLeftS` and `screenTireCompound`, apart from the channels that games send.

## Alternatives

- **Match digit shapes instead of using a model:** about 30 times faster in an early test, but it misread small text and cannot read names. The model is fast enough. [ADR 0039](0039-read-the-standings-board-when-it-matters.md) decides when to read.
- **Place the area on a snapshot in the dashboard:** built first. It showed an old picture instead of the game, and had to send that picture out of the shell.
- **Draw the edit window with a WebView, like the overlays:** less code, but it uses far more memory for one box and three buttons.
- **Hook the game's DirectX output to support exclusive fullscreen:** breaks with game updates and risks anti-cheat action. The driver must use borderless or windowed mode instead.
- **Read the game's memory:** breaks with game updates and risks anti-cheat action.
- **Send images to a cloud model:** too slow, costs money, and sends the driver's screen off the PC.
