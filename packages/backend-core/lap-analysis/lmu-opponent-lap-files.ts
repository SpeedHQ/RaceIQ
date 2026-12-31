import { join } from "node:path";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import {
  createLmuOpponentFrameEncoder,
  LmuOpponentLapWriter,
  LmuPlayerLapWriter,
  type LmuEncodableFrame,
} from "./lmu-opponent-lap-bin";
import type { LmuOpponentLapArtifact } from "./lmu-opponent-index-schema";
import type { LmuOpponentFrame, LmuOpponentLapEvent, LmuOpponentLapIndexRecord } from "./lmu-opponent-laps";

export const OPPONENT_LAP_DIRECTORY = "laps";
export const PLAYER_LAP_DIRECTORY = "player-laps";

const lapFile = (directory: string, ordinal: number) => `${directory}/${String(ordinal).padStart(8, "0")}.bin`;

/** Writes staged opponent laps from indexer events, so lap boundaries come from one place. */
export class LmuOpponentLapFiles {
  readonly laps: { record: LmuOpponentLapIndexRecord; artifact: LmuOpponentLapArtifact }[] = [];
  private readonly directory: string;
  private readonly sourceRevision: string;
  private readonly writers = new Map<number, LmuOpponentLapWriter>();
  private readonly encodable = createLmuOpponentFrameEncoder();

  constructor(directory: string, sourceRevision: string) {
    this.directory = directory;
    this.sourceRevision = sourceRevision;
  }

  async record(frame: LmuOpponentFrame, frameIndex: number, events: readonly LmuOpponentLapEvent[]): Promise<void> {
    let source: LmuEncodableFrame | undefined;
    for (const event of events) {
      if (event.kind !== "sample") {
        await this.close(event);
        continue;
      }
      let writer = this.writers.get(event.lap);
      if (!writer) {
        const file = lapFile(OPPONENT_LAP_DIRECTORY, event.lap);
        writer = new LmuOpponentLapWriter(join(this.directory, file), file, { sourceRevision: this.sourceRevision, ...event.start });
        this.writers.set(event.lap, writer);
      }
      await writer.sample(source ??= this.encodable(frame, frameIndex));
    }
  }

  async close(event: Exclude<LmuOpponentLapEvent, { kind: "sample" }>): Promise<void> {
    const writer = this.writers.get(event.lap);
    if (!writer) throw new Error("Opponent lap closed without samples");
    if (event.kind === "discard") {
      await writer.discard();
    } else {
      const { endSequence, coverage, validity } = event.record;
      this.laps.push({ record: event.record, artifact: await writer.finish({ endSequence, coverage, validity }) });
    }
    this.writers.delete(event.lap);
  }

  abort(): void {
    for (const writer of this.writers.values()) writer.abort();
  }
}

/** Writes the player's scoring rows for the player laps active on each source frame. */
export class LmuPlayerLapFiles {
  readonly artifacts = new Map<number, LmuOpponentLapArtifact>();
  private readonly directory: string;
  private readonly sourceRevision: string;
  private readonly writers = new Map<number, LmuPlayerLapWriter>();
  private nextFile = 0;

  constructor(directory: string, sourceRevision: string) {
    this.directory = directory;
    this.sourceRevision = sourceRevision;
  }

  async record(playerLapIds: readonly number[], context: LmuLiveContext | undefined): Promise<void> {
    for (const playerLapId of this.writers.keys()) {
      if (!playerLapIds.includes(playerLapId)) await this.close(playerLapId);
    }
    if (!playerLapIds.length || !context) return;
    const player = context.competitors?.find((entry) => entry.isPlayer);
    if (!player) return;
    for (const playerLapId of playerLapIds) {
      let writer = this.writers.get(playerLapId);
      if (!writer) {
        const file = lapFile(PLAYER_LAP_DIRECTORY, this.nextFile++);
        writer = new LmuPlayerLapWriter(join(this.directory, file), file, { sourceRevision: this.sourceRevision, playerLapId });
        this.writers.set(playerLapId, writer);
      }
      await writer.append(context.key, player);
    }
  }

  async finish(): Promise<void> {
    for (const playerLapId of this.writers.keys()) await this.close(playerLapId);
  }

  abort(): void {
    for (const writer of this.writers.values()) writer.abort();
  }

  private async close(playerLapId: number): Promise<void> {
    this.artifacts.set(playerLapId, await this.writers.get(playerLapId)!.finish());
    this.writers.delete(playerLapId);
  }
}
