import { evoAssetDecoder, evoGroundTileDecoder, evoSatelliteDecoder } from "../evo-scene-resources";
import { f1CircuitDecoder } from "../f1-scene-resources";
import type { AssetManifestRibbon } from "../fm-scene";
import { fmTextureDecoder, type FmTextureInput } from "../fm-scene/surfaces";
import type { FmTextureResult } from "../fm-scene/texture";
import {
  fmBaseTileDecoder,
  fmMeshDecoder,
  fmVenueManifestDecoder,
  fmVenueMetaDecoder,
  type FmBaseTileInput,
  type FmBaseTileResult,
  type FmManifestInput,
  type FmMeshInput,
  type FmMeshResult,
  type FmMetaInput,
  type FmMetaResult,
} from "../fm-scene/venue";
import type { SceneDecoder } from "./scene-decoder";
import { ALIGNED_LAP_SET_JOB, alignedLapSetDecoder } from "../aligned-lap-set-decoder";
import { SEMANTIC_REPLAY_JOB, semanticReplayDecoder } from "../semantic-replay-decoder";
import { RACING_LINE_JOB, racingLineDecoder } from "../racing-line-decoder";

interface FmSceneDecoders {
  "fm-venue-manifest": SceneDecoder<FmManifestInput, AssetManifestRibbon>;
  "fm-venue-meta": SceneDecoder<FmMetaInput, FmMetaResult>;
  "fm-mesh": SceneDecoder<FmMeshInput, FmMeshResult>;
  "fm-base-tile": SceneDecoder<FmBaseTileInput, FmBaseTileResult>;
  "fm-texture": SceneDecoder<FmTextureInput, FmTextureResult | { missing: true }>;
}

/** Every decoder a pool worker can run. A game adds its decoders here. */
export const sceneDecoders = {
  "evo-asset": evoAssetDecoder,
  "evo-ground-tile": evoGroundTileDecoder,
  "evo-satellite": evoSatelliteDecoder,
  "f1-circuit": f1CircuitDecoder,
  ...({
    "fm-venue-manifest": fmVenueManifestDecoder,
    "fm-venue-meta": fmVenueMetaDecoder,
    "fm-mesh": fmMeshDecoder,
    "fm-base-tile": fmBaseTileDecoder,
    "fm-texture": fmTextureDecoder,
  } satisfies FmSceneDecoders),
  [ALIGNED_LAP_SET_JOB]: alignedLapSetDecoder,
  [SEMANTIC_REPLAY_JOB]: semanticReplayDecoder,
  [RACING_LINE_JOB]: racingLineDecoder,
};

export type SceneDecoders = typeof sceneDecoders;
