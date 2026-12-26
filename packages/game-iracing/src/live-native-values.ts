import { parseIRacingCarSetup, parseIRacingLiveSessionChannels, parseIRacingTrackGeography, type IRacingLiveSessionChannels } from "@raceiq/capture-formats/iracing/session-info";
import { liveNativeKeys } from "@raceiq/telemetry-core/telemetry/live/native-keys";
import type { IRacingParserState } from "./normalizer";

interface SessionChannelCache {
  sessionInfo: string;
  sessionNum: number;
  channels: IRacingLiveSessionChannels;
}

const sessionChannels = new WeakMap<IRacingParserState, SessionChannelCache>();

/**
 * Snapshot of the iRacing source channels the live schema reads (derived from the catalog sources of the live semantic ids), taken right
 * after a frame is parsed (the decoder reuses its value table on the next frame).
 * Keys are SDK variable names (`iRacing.<name>` sources) plus flat session-info
 * channels. Session-info arrays are indexed by CarIdx, matching the `CarIdx*`
 * arrays, and re-parsed only when the SessionInfo YAML or session number changes.
 */
export function buildIRacingLiveNativeValues(state: IRacingParserState): Readonly<Record<string, unknown>> | undefined {
  const { session, values, sessionInfo } = state.source;
  if (!session) return undefined;
  const snapshot: Record<string, unknown> = {};
  for (const name of liveNativeKeys("iracing")) {
    const value = values[name];
    if (value !== undefined) snapshot[name] = Array.isArray(value) ? value.slice() : value;
  }
  if (sessionInfo !== undefined) {
    let cache = sessionChannels.get(state);
    if (!cache || cache.sessionInfo !== sessionInfo || cache.sessionNum !== session.sessionNum) {
      cache = { sessionInfo, sessionNum: session.sessionNum, channels: parseIRacingLiveSessionChannels(sessionInfo, session.sessionNum) };
      sessionChannels.set(state, cache);
    }
    Object.assign(snapshot, cache.channels);
  }
  return snapshot;
}

/** Every channel of the newest frame. Too large to copy per packet, so only on-demand queries read it. */
export function readIRacingNativeValues(state: IRacingParserState): Readonly<Record<string, unknown>> | undefined {
  const { session, values, sessionInfo } = state.source;
  if (!session) return undefined;
  if (sessionInfo === undefined) return { ...values };
  return {
    ...values,
    ...parseIRacingTrackGeography(sessionInfo),
    ...parseIRacingLiveSessionChannels(sessionInfo, session.sessionNum),
    ...parseIRacingCarSetup(sessionInfo),
  };
}
