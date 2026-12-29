---
status: accepted
---
# Track and car pages lead with driving history

The Tracks and Cars pages open on what the driver has driven, latest first, with the full story of the selected item below. Items never driven follow as a list to explore. Every game uses the same two pages and leaves out data it does not have, instead of keeping one car page design per game.

Forza's spec table, class and drivetrain filters, car detail dialog and car compare are removed rather than moved. The approved design has no place for them.

Visits come from one per-game endpoint. The client derives best laps, gains and counts from it, so both pages always agree.

Plan: [Contract](../plans/logbook-pages-contract.md), [backend](../plans/logbook-pages-backend-plan.md), [UI](../plans/logbook-pages-ui-plan.md)
