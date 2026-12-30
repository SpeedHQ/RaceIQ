import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryVariableDefinition } from "@raceiq/shared/telemetry/catalog/contracts";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { channelIds, selectChannels } from "./lap-channels";
import { lapChannelReader } from "./lap-evidence";
import { resolveScopedLap } from "./lap-scope";

const lapId = z.number().int().positive().optional();
const fraction = z.number().min(0).max(1);

type Lap = NonNullable<Awaited<ReturnType<typeof getLapById>>>;
interface Total { sum: number; count: number; min: number; max: number; packetsByValue?: Map<number, number> }

const DISCRETE_UNITS = new Set(["count", "unitless", "level", "configuration", "1", "index", "id", "flags", "bitfield", "irsdk_PaceMode", "irsdk_EngineWarnings", "irsdk_TrkSurf"]);
const MAX_LISTED_VALUES = 8;
const isDiscreteChannel = (definition: TelemetryVariableDefinition) => definition.valueType === "number" && DISCRETE_UNITS.has(definition.canonicalUnit);

const round = (value: number) => Number(value.toPrecision(4));

interface TrackRange { start: number; end: number }

function isInRange(at: number | null, range: TrackRange | undefined): boolean {
  if (!range) return true;
  if (at === null) return false;
  return range.start <= range.end ? at >= range.start && at <= range.end : at >= range.start || at <= range.end;
}

function addValue(totals: Total[], element: number, raw: unknown, discreteUnit: boolean): void {
  const measured = typeof raw === "boolean" ? Number(raw) : raw;
  if (typeof measured !== "number" || !Number.isFinite(measured)) return;
  const total = totals[element] ??= { sum: 0, count: 0, min: Infinity, max: -Infinity, packetsByValue: discreteUnit ? new Map() : undefined };
  total.sum += measured;
  total.count++;
  total.min = Math.min(total.min, measured);
  total.max = Math.max(total.max, measured);
  if (!Number.isInteger(measured)) total.packetsByValue = undefined;
  else total.packetsByValue?.set(measured, (total.packetsByValue.get(measured) ?? 0) + 1);
}

function measureChannels(lap: Lap, definitions: readonly TelemetryVariableDefinition[], range: TrackRange | undefined) {
  const reader = lapChannelReader(lap, definitions.map((definition) => definition.id));
  const discreteUnits = definitions.map(isDiscreteChannel);
  const totals: Total[][] = definitions.map(() => []);
  let packets = 0;
  for (let index = 0; index < lap.telemetry.length; index++) {
    const { frame, fraction: at } = reader.read(index);
    if (!isInRange(at, range)) continue;
    packets++;
    for (const [channel, slot] of reader.slots.entries()) {
      const value = frame.readValue<unknown>(slot);
      if (Array.isArray(value)) value.forEach((raw, element) => addValue(totals[channel]!, element, raw, discreteUnits[channel]!));
      else addValue(totals[channel]!, 0, value, discreteUnits[channel]!);
    }
  }
  return { packets, totals };
}

const isDiscrete = (totals: readonly Total[]) => totals.every((total) => total.packetsByValue !== undefined);

function valueShares({ packetsByValue, count }: Total) {
  const common = [...packetsByValue!].sort((a, b) => b[1] - a[1]).slice(0, MAX_LISTED_VALUES);
  return Object.fromEntries(common.map(([value, packets]) => [value, round(packets / count)]));
}

function summary(totals: readonly Total[], definition: TelemetryVariableDefinition, discrete: boolean) {
  if (!totals.some(Boolean)) return null;
  const pick = <T>(read: (total: Total) => T) => {
    const values = Array.from(totals, (total) => total ? read(total) : null);
    return definition.shape === "scalar" ? values[0]! : values;
  };
  if (discrete) return { shareOfPacketsByValue: pick(valueShares), distinctValues: pick((total) => total.packetsByValue!.size) };
  const mean = pick((total) => round(total.sum / total.count));
  return definition.valueType === "boolean" ? { shareOfPacketsOn: mean } : { mean, min: pick((total) => round(total.min)), max: pick((total) => round(total.max)) };
}

function meanDifference(target: readonly Total[], reference: readonly Total[], definition: TelemetryVariableDefinition) {
  const values = Array.from(target, (total, element) => {
    const other = reference[element];
    return total && other ? round(total.sum / total.count - other.sum / other.count) : null;
  });
  return definition.shape === "scalar" ? values[0] ?? null : values;
}

function channelLimitations(gameId: GameId, definition: TelemetryVariableDefinition) {
  const link = definition.games[gameId];
  const limitations = [...definition.limitations, ...(link.kind === "unavailable" ? [] : link.limitations)];
  return limitations.length ? limitations : undefined;
}

function channelResult(gameId: GameId, definition: TelemetryVariableDefinition, target: readonly Total[], reference: readonly Total[] | undefined) {
  const discrete = isDiscreteChannel(definition) && isDiscrete(target) && isDiscrete(reference ?? []);
  return {
    id: definition.id,
    unit: definition.canonicalUnit,
    order: definition.shape === "scalar" ? undefined : definition.ordering,
    target: summary(target, definition, discrete),
    reference: reference && summary(reference, definition, discrete),
    meanDifference: reference && !discrete ? meanDifference(target, reference, definition) : undefined,
    limitations: channelLimitations(gameId, definition),
  };
}

async function loadLap(context: object | undefined, id: number | undefined) {
  const lap = await getLapById(resolveScopedLap(context, id));
  if (!lap?.telemetry.length || !lap.gameId) throw new Error("Recorded lap telemetry unavailable.");
  return lap;
}

export const compareChannelsTool = createTool({
  id: "compare-channels",
  description: "Mean, min and max of up to 12 channels from list_channels, over a track fraction range (start>end wraps) or the whole lap. With referenceLapId, also the same range of that lap and the difference in means (target minus reference). Useful for tyre and brake temperature, wheel slip, suspension, acceleration, DRS and fuel. Slip and acceleration are signed, so read min and max too. Gears, counts, codes and flags give the share of packets at each value (8 most common) instead, with no difference. null means not measured. A difference is an observation, not proof of the time it cost.",
  inputSchema: z.object({
    lapId,
    referenceLapId: lapId,
    range: z.object({ start: fraction, end: fraction }).optional(),
    channels: channelIds.min(1),
  }),
  execute: async (input, ctx) => {
    const lap = await loadLap(ctx?.requestContext, input.lapId);
    const definitions = selectChannels(lap.gameId!, input.channels);
    const target = measureChannels(lap, definitions, input.range);
    let reference: ReturnType<typeof measureChannels> | undefined;
    if (input.referenceLapId !== undefined) {
      const referenceLap = await loadLap(ctx?.requestContext, input.referenceLapId);
      if (!lap.trackId || lap.trackId !== referenceLap.trackId || lap.gameId !== referenceLap.gameId) throw new Error("Paired laps must share game and track.");
      reference = measureChannels(referenceLap, definitions, input.range);
    }
    if (!target.packets || reference?.packets === 0) return { available: false, reason: "No measured positions in this part of the lap" };
    return {
      available: true,
      lapId: lap.id,
      referenceLapId: input.referenceLapId,
      channels: definitions.map((definition, index) => channelResult(lap.gameId!, definition, target.totals[index]!, reference?.totals[index])),
    };
  },
});
