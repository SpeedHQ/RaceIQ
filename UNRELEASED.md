### Features

### Fixes

- Open recorded laps faster and use less memory on the session replay page. Existing recordings need no conversion.
- Spectate loads recorded motion for both laps before detailed telemetry. Seeking and playback keep their position as detail arrives. Existing recordings need no conversion.
- Defer comparison charts until Focus View opens. Production builds load route components on demand.

### Internal

- Prepare and verify lap files before importing demo recordings with `db:seed`.
- Remove the legacy recording layout option from `db:seed`.
