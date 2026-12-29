import { describe, expect, test } from "bun:test";
import { getAcEvoTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { acEvoTrackGeometry } from "@raceiq/game-ac-evo/track-geometry";

describe("AC Evo native track geometry", () => {
  test("resolves curated geometry by native identity and safely misses unknown layouts", () => {
    const tracks = [...getAcEvoTracks().values()];
    const curated = tracks.find((track) =>
      track.commonTrackName
      && acEvoTrackGeometry.outline(track.id, { sharedName: track.commonTrackName })
      && acEvoTrackGeometry.boundaries(track.id));
    expect(curated).toBeDefined();
    expect(acEvoTrackGeometry.outline(curated!.id, { sharedName: curated!.commonTrackName })).not.toBeNull();
    expect(acEvoTrackGeometry.boundaries(curated!.id)).not.toBeNull();
    const unknownId = JSON.stringify(["Definitely Unknown Track", "Unknown Layout"]);
    expect(acEvoTrackGeometry.outline(unknownId)).toBeNull();
    expect(acEvoTrackGeometry.boundaries(unknownId)).toBeNull();
  });
});
