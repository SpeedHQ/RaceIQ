import { F1_HEADER_SIZE, F1_PACKET_IDS, parseF1Header } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { OnlineRecordingError } from "./online-recording-codec";

const GAME_MODE_AT = F1_HEADER_SIZE + 665;
const RULE_SET_AT = F1_HEADER_SIZE + 666;
const EQUAL_PERFORMANCE_AT = F1_HEADER_SIZE + 679;
const SESSIONS_IN_WEEKEND_AT = F1_HEADER_SIZE + 702;
const TIME_TRIAL = { gameMode: 5, ruleSet: 2 };
/** Grand Prix, Splitscreen, Online Custom and Online Weekly Event: car upgrades count there unless equal performance is on. */
const MODES_WITH_EQUAL_CARS: ReadonlySet<number> = new Set([4, 6, 7, 15]);
const PRACTICE_QUALIFYING_AND_RACE_RULES: ReadonlySet<number> = new Set([0, 1]);

/** The leaderboard server applies the same rule, so a change here needs one there. */
export function isF1ModeAllowed(sessionPacket: Buffer): boolean {
  const gameMode = sessionPacket.readUInt8(GAME_MODE_AT);
  const ruleSet = sessionPacket.readUInt8(RULE_SET_AT);
  if (gameMode === TIME_TRIAL.gameMode) return ruleSet === TIME_TRIAL.ruleSet;
  return MODES_WITH_EQUAL_CARS.has(gameMode) && PRACTICE_QUALIFYING_AND_RACE_RULES.has(ruleSet) && sessionPacket.readUInt8(EQUAL_PERFORMANCE_AT) === 1;
}

/** In the first second or two of a session the game sends its settings, and the number of sessions in the weekend, as zeros. */
const isWithoutSettings = (sessionPacket: Buffer): boolean =>
  sessionPacket.subarray(EQUAL_PERFORMANCE_AT, SESSIONS_IN_WEEKEND_AT + 1).every((byte) => byte === 0);

/** Laps only count from a mode where the car cannot have upgrades. A lap that does not say its mode does not count. */
export function assertF1ModeCounts(native: Buffer): void {
  let isKnown = false;
  for (const record of iterateSessionCaptureRecords(native, 0, { strict: true })) {
    if (record.kind !== "frame" || parseF1Header(record.frame).packetId !== F1_PACKET_IDS.SESSION) continue;
    if (isF1ModeAllowed(record.frame)) isKnown = true;
    else if (!isWithoutSettings(record.frame)) throw new OnlineRecordingError("mode_not_allowed");
  }
  if (!isKnown) throw new OnlineRecordingError("mode_not_allowed");
}
