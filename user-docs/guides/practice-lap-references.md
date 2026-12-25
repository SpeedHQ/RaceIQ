# Practice lap references

Open **Live** during a practice or time-trial session. When RaceIQ receives a
known car, track layout, and enough telemetry to show braking and throttle
markers, the dashboard offers a **Reference** picker above the live data.

- **Last lap** and **Session best** compare against laps from the running session.
- **All-time best** uses your best eligible lap for this game, car and layout.
  An imported lap marked as another driver's lap cannot replace your own best.
- **Next step** finds a real recorded lap near 0.4% faster than your personal
  best. If none is close enough, RaceIQ does not invent a reference.
- **Fastest local lap** may use a lap you imported from another driver.
- **Pinned lap** lets you choose an eligible lap by time, date and ID. The
  dashboard remembers your choice for this game, car and layout. Pin loading
  is supported on the local dashboard, not from a remote viewer.
- **Racing line** uses your available cached racing line instead of a lap.

Use **Sessions** or **Laps** to import and export lap archives. When importing
another driver's archive, mark it as theirs. Start a new practice session to
refresh history if an imported reference doesn't appear right away. References
need a valid pace lap with usable recording data. If the live source does not
identify its practice mode or expose the inputs the marker widgets need, the
practice picker is not shown.
