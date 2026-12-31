---
status: accepted
---
# Read standings from the screen

## Context

Forza Motorsport telemetry reports the player's position and nothing about other cars, so the Race Engineer cannot give gaps. AC Evo reports the gaps to the nearest cars on track, but not their names, race positions or penalties. The in-game standings boards show all of these.

## Decision

Capture the game window in the desktop shell, read the board there with two small local text recognition models from PaddleOCR, and send only the text to the backend. The backend checks each read against telemetry before the Race Engineer can use it. Telemetry wins where both have a value. The feature is off by default for each game.

Reading in the shell keeps images in the process that captured them. Checking in the backend keeps the rules next to the telemetry they depend on.

## Alternatives

- **Match digit shapes instead of using a model:** about 30 times faster in an early test, but it misread small text and cannot read names. The model is fast enough for two reads per second.
- **Read the game's memory:** breaks with game updates and risks anti-cheat action.
- **Send images to a cloud model:** too slow, costs money, and sends the driver's screen off the PC.

Plan: [contract](../plans/screen-standings-ocr-contract.md), [backend and desktop shell](../plans/screen-standings-ocr-backend-plan.md), [UI](../plans/screen-standings-ocr-ui-plan.md)
