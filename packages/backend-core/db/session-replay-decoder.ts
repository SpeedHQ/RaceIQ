import type { LiveEngineerReplaySourceProfileV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import type { AccBroadcastCaptureEvent } from "@raceiq/capture-formats/acc/broadcast-capture";
import { parseAccBroadcastMessage } from "@raceiq/capture-formats/acc/broadcast-protocol";
import { AccBroadcastState, attachAccBroadcastSnapshot } from "@raceiq/capture-formats/acc/broadcast-state";
import { GRAPHICS } from "@raceiq/capture-formats/acc/structs";
import { unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import type { SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

type CaptureRecord<Kind extends SessionCaptureRecord["kind"]> = Extract<SessionCaptureRecord, { kind: Kind }>;

/** Packets of a whole session, with what the recording held besides them. */
export interface SessionReplay {
  readonly packets: TelemetryPacket[];
  readonly segmentCount: number;
  readonly validBroadcastRecords: number;
  readonly malformedBroadcastRecords: number;
  readonly missingBroadcastFrame: boolean;
  /** Player frames that carry a recorded clock. */
  readonly capturedClockFrames: number;
  readonly skippedMalformedFrames: number;
}

function applyDatagram(broadcast: AccBroadcastState, event: AccBroadcastCaptureEvent): void {
  const message = parseAccBroadcastMessage(event.payload);
  if (message) broadcast.apply(message, event.receivedAtMs);
  else broadcast.markMalformed("malformed-datagram");
}

function applyBroadcastEvent(broadcast: AccBroadcastState, event: AccBroadcastCaptureEvent): void {
  switch (event.kind) {
    case "datagram": return applyDatagram(broadcast, event);
    case "socket-open": return broadcast.setSocketConnected(true);
    case "socket-close":
    case "socket-error": return broadcast.setSocketConnected(false);
    case "explicit-reset": return broadcast.reset();
    case "queue-overflow": return broadcast.markMalformed("capture-overflow");
  }
}

/** Replays capture records through the game's parser, joining ACC Broadcast data to the frame it preceded. */
export class SessionReplayDecoder implements SessionReplay {
  readonly packets: TelemetryPacket[] = [];
  segmentCount = 0;
  validBroadcastRecords = 0;
  malformedBroadcastRecords = 0;
  missingBroadcastFrame = false;
  capturedClockFrames = 0;
  skippedMalformedFrames = 0;
  private readonly game: ServerGameAdapter;
  private readonly broadcast: AccBroadcastState | null;
  private parserState: unknown;
  private replayClock = 0;
  private frameClock: number | null = null;
  private previousSequence: number | null = null;
  private sawBroadcastInSegment = false;
  private inContext = false;

  constructor(game: ServerGameAdapter, gameId: GameId) {
    this.game = game;
    this.parserState = game.createParserState?.() ?? null;
    this.broadcast = gameId === "acc" ? new AccBroadcastState({ now: () => this.replayClock }) : null;
  }

  accept(record: SessionCaptureRecord): void {
    switch (record.kind) {
      case "segment-boundary": return this.startSegment();
      case "segment-context":
        this.inContext = true;
        return;
      case "segment-context-end":
        this.inContext = false;
        this.forgetBroadcastClock();
        return;
      case "acc-broadcast": return this.acceptBroadcast(record);
      case "acc-broadcast-malformed":
        this.malformedBroadcastRecords++;
        this.sawBroadcastInSegment = true;
        this.broadcast?.markMalformed("malformed-capture-record");
        this.forgetBroadcastClock();
        return;
      case "frame": return this.acceptFrame(record);
    }
  }

  private startSegment(): void {
    this.segmentCount++;
    this.parserState = this.game.createParserState?.() ?? null;
    this.broadcast?.reset();
    this.replayClock = 0;
    this.forgetBroadcastClock();
    this.sawBroadcastInSegment = false;
    this.inContext = false;
  }

  private forgetBroadcastClock(): void {
    this.frameClock = null;
    this.previousSequence = null;
  }

  private acceptBroadcast({ batch }: CaptureRecord<"acc-broadcast">): void {
    this.validBroadcastRecords++;
    this.sawBroadcastInSegment = true;
    for (const event of batch.events) {
      this.replayClock = event.receivedAtMs;
      if (this.broadcast) {
        if (this.isSequenceGap(event.sequence)) this.broadcast.markMalformed("sequence-gap");
        applyBroadcastEvent(this.broadcast, event);
      }
      this.previousSequence = event.sequence;
    }
    this.replayClock = batch.frameReceivedAtMs;
    this.frameClock = this.replayClock;
  }

  /** Context keeps only some events, so there a sequence may skip ahead but not repeat or go back. */
  private isSequenceGap(sequence: number): boolean {
    if (this.previousSequence === null) return false;
    const distance = (sequence - this.previousSequence) >>> 0;
    return this.inContext ? distance === 0 || distance >= 0x80000000 : distance !== 1;
  }

  private acceptFrame({ frame, frameTimeMs }: CaptureRecord<"frame">): void {
    if (this.segmentCount === 0) this.segmentCount = 1;
    const clock = this.takeFrameClock(frameTimeMs);
    try {
      const packet = this.game.tryParse(frame, this.parserState);
      if (!packet) return;
      if (this.broadcast) this.attachBroadcast(this.broadcast, packet, frame, clock);
      if (this.inContext) return;
      if (this.broadcast && clock !== null) this.capturedClockFrames++;
      this.packets.push(packet);
    } catch {
      this.skippedMalformedFrames++;
      // One malformed native frame must not discard the session.
    }
  }

  /** The Broadcast clock belongs to one frame only; frames without it use their own recorded time. */
  private takeFrameClock(frameTimeMs: number | undefined): number | null {
    const clock = this.frameClock;
    this.frameClock = null;
    if (clock === null && this.sawBroadcastInSegment && !this.inContext && this.broadcast) {
      this.broadcast.markMalformed("malformed-capture-record");
      this.missingBroadcastFrame = true;
    }
    return clock ?? frameTimeMs ?? null;
  }

  private attachBroadcast(broadcast: AccBroadcastState, packet: TelemetryPacket, frame: Buffer, clock: number | null): void {
    const triplet = unpackTriplet(frame);
    const playerCarIndex = triplet && triplet.graphics.length >= GRAPHICS.playerCarID.offset + 4
      ? triplet.graphics.readInt32LE(GRAPHICS.playerCarID.offset) : -1;
    broadcast.setPlayerCarIndex(playerCarIndex);
    attachAccBroadcastSnapshot(packet, playerCarIndex, broadcast.snapshot());
    if (clock !== null) packet.TimestampMS = clock;
  }
}

function hasMalformedBroadcast(replay: SessionReplay): boolean {
  return replay.malformedBroadcastRecords > 0 || replay.missingBroadcastFrame;
}

function hasSourceClock(gameId: GameId, { packets, capturedClockFrames }: SessionReplay): boolean {
  if (gameId === "iracing" || gameId === "f1-2025") return true;
  return gameId === "acc" && packets.length > 0 && capturedClockFrames === packets.length;
}

function captureKindOf(rawFile: string): LiveEngineerReplaySourceProfileV1["captureKind"] {
  if (rawFile.endsWith(".motec.zip")) return "motec-packets";
  return rawFile.endsWith(".gz") ? "compressed-capture" : "capture";
}

function accLimitations(replay: SessionReplay, sourceClockCaptured: boolean): string[] {
  const limitations: string[] = [];
  if (replay.validBroadcastRecords === 0) limitations.push("persisted-source-not-captured:broadcast");
  limitations.push(sourceClockCaptured ? "source-clock-captured:acc-broadcast" : "source-clock-not-captured");
  if (hasMalformedBroadcast(replay)) limitations.push("malformed-source-record:acc-broadcast");
  return limitations;
}

function limitationsOf(gameId: GameId, replay: SessionReplay, sourceClockCaptured: boolean): string[] {
  switch (gameId) {
    case "fm-2023": return ["player-only-telemetry", "source-clock-not-captured"];
    case "acc": return accLimitations(replay, sourceClockCaptured);
    case "ac-evo": return ["persisted-source-not-captured:broadcast", "source-clock-not-captured", "inherited-acc-broadcast-mappings-excluded"];
    case "f1-2025": return ["no-game-branch:spotter"];
    default: return ["native-spotter-requires-captured-car-left-right", "v2-and-ibt-session-info-limitations"];
  }
}

function accOpponentCapture(replay: SessionReplay): LiveEngineerReplaySourceProfileV1["opponentSourceCapture"] {
  const recordCount = replay.validBroadcastRecords;
  if (hasMalformedBroadcast(replay)) return { source: "acc-broadcast", status: "malformed", recordCount };
  return { source: "acc-broadcast", status: recordCount > 0 ? "captured" : "unavailable", recordCount };
}

/** What a session's recording can and cannot tell the replayed race engineer. */
export function describeReplaySource(gameId: GameId, rawFile: string, replay: SessionReplay): LiveEngineerReplaySourceProfileV1 {
  const sourceClockCaptured = hasSourceClock(gameId, replay);
  return {
    gameId,
    captureKind: captureKindOf(rawFile),
    limitations: limitationsOf(gameId, replay, sourceClockCaptured),
    sourceClockCaptured,
    opponentSourceCapture: gameId === "acc" ? accOpponentCapture(replay) : null,
    segmentCount: replay.segmentCount,
    skippedMalformedFrames: replay.skippedMalformedFrames,
    nativeSessionInfo: gameId === "iracing",
    retainedPrefix: rawFile.length > 0,
  };
}
