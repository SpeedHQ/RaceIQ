import { evoAssetDecoder, evoGroundTileDecoder, evoSatelliteDecoder } from "../evo-scene-resources";
import { f1CircuitDecoder } from "../f1-scene-resources";
import { fmTextureDecoder } from "../fm-scene/surfaces";
import { fmBaseTileDecoder, fmMeshDecoder, fmVenueManifestDecoder, fmVenueMetaDecoder } from "../fm-scene/venue";
import { ALIGNED_LAP_SET_JOB, alignedLapSetDecoder } from "../aligned-lap-set-decoder";
import { SEMANTIC_REPLAY_JOB, semanticReplayDecoder } from "../semantic-replay-decoder";
import { RACING_LINE_JOB, racingLineDecoder } from "../racing-line-decoder";

/** Every decoder a pool worker can run. A game adds its decoders here. */
export const sceneDecoders = {
  "evo-asset": evoAssetDecoder,
  "evo-ground-tile": evoGroundTileDecoder,
  "evo-satellite": evoSatelliteDecoder,
  "f1-circuit": f1CircuitDecoder,
  "fm-venue-manifest": fmVenueManifestDecoder,
  "fm-venue-meta": fmVenueMetaDecoder,
  "fm-mesh": fmMeshDecoder,
  "fm-base-tile": fmBaseTileDecoder,
  "fm-texture": fmTextureDecoder,
  [ALIGNED_LAP_SET_JOB]: alignedLapSetDecoder,
  [SEMANTIC_REPLAY_JOB]: semanticReplayDecoder,
  [RACING_LINE_JOB]: racingLineDecoder,
};

export type SceneDecoders = typeof sceneDecoders;
