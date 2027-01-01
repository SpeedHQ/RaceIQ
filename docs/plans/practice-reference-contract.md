# Live practice reference contract

- Use a profile scope of game, car, and track identity. Empty and unknown IDs
  are not a scope. Eligible candidates are valid, ready, replayable pace laps
  with a positive finite time and are not experiment-excluded.
- Personal best is owned by the active driver. Historical import marked
  “others” is eligible for fastest local, next step, and a pinned reference,
  but never changes personal best. Next step is an actual faster lap near
  99.6% of the personal best time. Missing or unreadable selections stay
  unavailable; do not silently substitute a different lap.
- Use the existing input marker reference modes alongside next step and fastest
  local. A pin identifies a concrete eligible lap inside the current scope.
  Keep pin selection viewer-specific unless a shared global behavior is explicitly
  chosen; editing one overlay must not silently update another.
- Expose practice references when the game supports input markers and the
  session is practice or time trial. Leave existing race modes and Racing Line
  behavior unchanged. Use Sessions/Laps for archive transfer.
