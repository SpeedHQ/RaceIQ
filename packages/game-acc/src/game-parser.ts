import type { TelemetryParser } from "@raceiq/shared/telemetry/parser";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapIndexPacket } from "@raceiq/shared/telemetry/lap-index";
import { ACC_PACKED_MAGIC, unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { STATIC } from "@raceiq/capture-formats/acc/structs";
import { parseAccBuffers } from "./parser";
import { parseAccLapIndex } from "./lap-index";
import { readWString } from "./utils";
import { getAccParserCarByModel, getAccParserTrackByName } from "@raceiq/game-acc-metadata/parser-data-resolver";

interface AccIdentitySource {
  carOrdinal: number;
  trackOrdinal: number;
  staticData: Buffer;
}

/** Packed frames store -1 for an ordinal the recorder had not resolved. */
function ordinalId(ordinal: number): string {
  return ordinal < 0 ? "" : String(ordinal);
}

/** Names on the static page win over the packed ordinals when the catalog knows them. */
function resolveSourceIds({ carOrdinal, trackOrdinal, staticData }: AccIdentitySource): { carId: string; trackId: string } {
  let carId = ordinalId(carOrdinal);
  let trackId = ordinalId(trackOrdinal);
  if (staticData.length >= STATIC.SIZE) {
    const cm = readWString(staticData, STATIC.carModel.offset, STATIC.carModel.size);
    const car = cm ? getAccParserCarByModel(cm)?.id : undefined;
    if (car != null) carId = String(car);
    const tn = readWString(staticData, STATIC.track.offset, STATIC.track.size);
    const track = tn ? getAccParserTrackByName(tn)?.id : undefined;
    if (track != null) trackId = String(track);
  }
  return { carId, trackId };
}

// ACC parser is frame-local; checkpoint restore requires no payload.
export const accParser: TelemetryParser<null> = {
  canHandle(buf) { return buf.length > 4 && buf.readUInt32LE(0) === ACC_PACKED_MAGIC; },
  tryParse(buf, _state, timestampMs = 0): TelemetryPacket | null {
    const triplet = unpackTriplet(buf);
    if (!triplet) return null;
    return parseAccBuffers(triplet.physics, triplet.graphics, triplet.staticData, { ...resolveSourceIds(triplet), timestampMs });
  },
  tryParseLapIndex(buf, _state, timestampMs = 0): LapIndexPacket | null {
    const t = unpackTriplet(buf);
    return t ? parseAccLapIndex(t.physics, t.graphics, t.staticData, ordinalId(t.carOrdinal), ordinalId(t.trackOrdinal), timestampMs) : null;
  },
  primeParserState() {},
  createParserState() { return null; },
};
