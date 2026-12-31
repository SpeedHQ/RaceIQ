import type { TelemetryVariableDefinition } from "@raceiq/shared/telemetry/catalog/contracts";
import type { Mapping, NativeObject, Reader, ReaderContext, SourceReading } from "./plan";
import { compileSource, packetField, readSource, sources, type CompiledSource } from "./value";

function setReading(
  reading: SourceReading,
  context: ReaderContext,
  mapping: Exclude<Mapping, { kind: "unavailable" }>,
  sourceChannel: string,
  sourceValue: unknown,
  value: unknown = sourceValue,
): SourceReading {
  reading.value = value;
  reading.observation = context.observe(sourceChannel, sourceValue, mapping.freshness);
  reading.sourceChannel = sourceChannel;
  return reading;
}

const WHEEL_SOURCE_KEY_ALIASES: Readonly<Record<string, string>> = {
  FL: "LF",
  FR: "RF",
  RL: "LR",
  RR: "RR",
};

function sourcesForOrderingKey(keyedSources: Record<string, readonly string[]>, key: string): readonly string[] | undefined {
  return keyedSources[key] ?? keyedSources[WHEEL_SOURCE_KEY_ALIASES[key]];
}

const CANONICAL_PASS_THROUGH: Readonly<Record<string, true>> = {
  "identity.player-car-index": true,
  "identity.player-car-class-id": true,
  "session.session-type": true,
  "race.competitor.car-index": true,
  "race.competitor.driver-id": true,
  "race.competitor.driver-name": true,
  "race.competitor.car-class-id": true,
  "race.competitor.car-class-name": true,
  "race.competitor.laps-complete": true,
  "race.competitor.pit-status": true,
  "race.competitor.track-location": true,
  "race.competitor.connected": true,
  "timing.competitor.last-lap-time": true,
  "timing.competitor.best-lap-time": true,
};

const DAMAGE_FRACTION_IDS: ReadonlySet<string> = new Set(["damage.aero-damage", "damage.engine-damage", "damage.suspension-damage", "damage.brakes-damage"]);

const IRACING_IDENTITY_CONVERSIONS: Readonly<Record<string, true>> = {
  "timing.competitor.lap-fraction": true,
  "race.competitor.track-location": true,
  "identity.player-car-index": true,
  "session.laps-remaining": true,
  "timing.total-laps": true,
};

function lmuSnapshotContext(frame: NativeObject): unknown {
  if ("lmuContext" in frame) return frame.lmuContext;
  const packet = frame.packet;
  if (packet === null || typeof packet !== "object" || Array.isArray(packet) || !("lmuContext" in packet)) return undefined;
  return packet.lmuContext;
}

function lmuCompetitorChannel(competitor: unknown, semanticId: string): { available: boolean; value: unknown } {
  if (competitor === null || typeof competitor !== "object" || Array.isArray(competitor) || !("channels" in competitor)) {
    return { available: false, value: null };
  }
  const channels = competitor.channels;
  if (channels === null || typeof channels !== "object" || Array.isArray(channels)) return { available: false, value: null };
  const channel: unknown = Reflect.get(channels, semanticId);
  if (channel === null || typeof channel !== "object" || Array.isArray(channel)) return { available: false, value: null };
  const state = "state" in channel ? channel.state : undefined;
  const channelValue = "value" in channel ? channel.value : undefined;
  if (state !== "ok" || channelValue === undefined || channelValue === null) return { available: false, value: null };
  return { available: true, value: channelValue };
}

function lmuSnapshotCompetitorArray(frame: NativeObject, semanticId: string): unknown[] | undefined {
  const context = lmuSnapshotContext(frame);
  if (context === null || typeof context !== "object" || !("competitors" in context)) return undefined;
  const competitors = context.competitors;
  if (!Array.isArray(competitors) || competitors.length === 0) return undefined;
  const entries = competitors.map((competitor) => lmuCompetitorChannel(competitor, semanticId));
  return entries.some((entry) => entry.available) ? entries.map((entry) => entry.value) : undefined;
}

function lmuOpponentArrayExecutor(variable: TelemetryVariableDefinition, mapping: Exclude<Mapping, { kind: "unavailable" }>): Reader | undefined {
  if (variable.shape !== "structured") return undefined;
  const sourcePaths = sources(mapping);
  if (!sourcePaths.some((source) => source.startsWith("lmu.competitor") || source.startsWith("LMU.ScoringSnapshot."))) return undefined;
  const candidates = sourcePaths.flatMap((source): { source: CompiledSource; snapshotId: string | undefined }[] =>
    source.startsWith("lmu.competitor")
      ? [{ source: compileSource(source), snapshotId: undefined }]
      : source.startsWith("LMU.ScoringSnapshot.")
        ? [{ source: compileSource(source), snapshotId: source.slice("LMU.ScoringSnapshot.".length) }]
        : [],
  );
  const reading = {} as SourceReading;
  return (frame, context) => {
    for (const { source, snapshotId } of candidates) {
      const value = snapshotId === undefined ? readSource(frame, source) : lmuSnapshotCompetitorArray(frame, snapshotId);
      if (Array.isArray(value)) return setReading(reading, context, mapping, source.channel, value);
    }
    return undefined;
  };
}

export function trustedNativeExecutor(variable: TelemetryVariableDefinition, mapping: Exclude<Mapping, { kind: "unavailable" }>): Reader | undefined {
  const lmuOpponent = lmuOpponentArrayExecutor(variable, mapping);
  if (lmuOpponent) return lmuOpponent;
  if (mapping.kind !== "normalized" || mapping.execution?.kind !== "conversion") {
    return undefined;
  }

  const sourcePaths = sources(mapping);
  const nativeUnit = mapping.nativeUnit.trim().toLowerCase();
  const canonicalUnit = variable.canonicalUnit.trim().toLowerCase();
  const reading = {} as SourceReading;
  // iRacing SDK values whose declared conversion is an identity: CarIdxLapDistPct is already 0-1,
  // CarIdxTrackSurface already carries irsdk_TrkLoc ordinals, counts/indices need no rescaling,
  // and the first available source (Ex before deprecated, SessionLapsTotal first) wins.
  if (IRACING_IDENTITY_CONVERSIONS[variable.id] === true && !(CANONICAL_PASS_THROUGH[variable.id] && variable.id.includes(".competitor.")) && sourcePaths.every((source) => source.toLowerCase().startsWith("iracing."))) {
    return readerFor(variable, mapping);
  }
  const compiledSources = sourcePaths.map(compileSource);
  const nativeTemperature = (variable.id === "engine.coolant-temperature" || variable.id === "engine.oil-temperature") && nativeUnit === "c" && canonicalUnit === "°c";
  const nativeSteeringTorque = variable.id === "inputs.steering-wheel-torque" && nativeUnit === "n*m" && canonicalUnit === "n·m";
  if (nativeTemperature || nativeSteeringTorque) {
    return (frame, context) => {
      for (const source of compiledSources) {
        const value = readSource(frame, source);
        if (typeof value === "number" && Number.isFinite(value)) return setReading(reading, context, mapping, source.channel, value);
      }
      return undefined;
    };
  }
  if (variable.id === "weather.relative-humidity" && canonicalUnit === "%") {
    return (frame, context) => {
      for (const source of compiledSources) {
        const raw = readSource(frame, source);
        if (source.channel === "iRacing.RelativeHumidity") {
          if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && raw <= 1) return setReading(reading, context, mapping, source.channel, raw, raw * 100);
        } else if (typeof raw === "string" && /^\s*\d+(?:\.\d+)?\s*%\s*$/.test(raw)) {
          const value = Number.parseFloat(raw);
          if (value >= 0 && value <= 100) return setReading(reading, context, mapping, source.channel, raw, value);
        }
      }
      return undefined;
    };
  }
  if (variable.id === "tire.temperature.surface.representative" && nativeUnit === "°f" && canonicalUnit === "°c") {
    const reader = readerFor(variable, mapping);
    if (!reader) return undefined;
    const values = new Array<unknown>(4);
    return (frame, context) => {
      const sourceReading = reader(frame, context);
      if (!sourceReading) return undefined;
      const sourceValues = Array.isArray(sourceReading.value) ? sourceReading.value : [];
      for (let index = 0; index < values.length; index += 1) {
        const value = sourceValues[index];
        values[index] = typeof value === "number" && Number.isFinite(value) ? (value - 32) * (5 / 9) : value;
      }
      sourceReading.value = values;
      return sourceReading;
    };
  }
  if (variable.id === "session.session-type" && nativeUnit === "text") {
    return (frame, context) => {
      for (const source of compiledSources) {
        const value = readSource(frame, source);
        if (typeof value === "string" && value.length > 0) {
          return setReading(reading, context, mapping, source.channel, value);
        }
      }
      return undefined;
    };
  }
  if (DAMAGE_FRACTION_IDS.has(variable.id) && nativeUnit === "fraction" && canonicalUnit === "%") {
    const values = new Array<unknown>(4);
    return (frame, context) => {
      for (const source of compiledSources) {
        const raw = readSource(frame, source);
        if (typeof raw === "number" && Number.isFinite(raw)) return setReading(reading, context, mapping, source.channel, raw, raw * 100);
        if (Array.isArray(raw) && raw.length === values.length) {
          for (let index = 0; index < values.length; index += 1) {
            const value = raw[index];
            values[index] = typeof value === "number" && Number.isFinite(value) ? value * 100 : value;
          }
          return setReading(reading, context, mapping, source.channel, raw, values);
        }
      }
      return undefined;
    };
  }
  if (variable.id === "fuel.fuel-percent" && nativeUnit === "fraction") {
    return (frame, context) => {
      for (const source of compiledSources) {
        const value = readSource(frame, source);
        if (typeof value === "number" && Number.isFinite(value)) {
          return setReading(reading, context, mapping, source.channel, value, value * 100);
        }
      }
      return undefined;
    };
  }
  if (variable.id === "timing.lap-fraction" && nativeUnit === "fraction") {
    return (frame, context) => {
      for (const source of compiledSources) {
        const value = readSource(frame, source);
        if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1) {
          return setReading(reading, context, mapping, source.channel, value);
        }
      }
      return undefined;
    };
  }
  if (variable.id === "identity.track.altitude" && canonicalUnit === "m" && nativeUnit === "value-with-unit") {
    return (frame, context) => {
      for (const source of compiledSources) {
        const raw = readSource(frame, source);
        const value = typeof raw === "number" ? raw
          : typeof raw === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s+m$/i.test(raw.trim())
            ? Number.parseFloat(raw) : Number.NaN;
        if (Number.isFinite(value)) return setReading(reading, context, mapping, source.channel, raw, value);
      }
      return undefined;
    };
  }
  if (CANONICAL_PASS_THROUGH[variable.id]) {
    // Native iRacing arrays are indexed by CarIdx, not by joined identity row.
    // Only normalized extension values may execute these canonical mappings.
    const canonicalSources = sourcePaths.filter((source) =>
      !source.startsWith("iRacing.") &&
      (!variable.id.includes(".competitor.") || !source.startsWith("iracing.") || source.startsWith("iracing.competitor"))).map(compileSource);
    return (frame, context) => {
      for (const source of canonicalSources) {
        const value = readSource(frame, source);
        const valid = value !== undefined && value !== null && (variable.shape === "scalar" ? !Array.isArray(value) : Array.isArray(value));
        if (valid) return setReading(reading, context, mapping, source.channel, value);
      }
      return undefined;
    };
  }
  if (variable.id !== "timing.track-length") return undefined;

  const multiplier = nativeUnit === "km" ? 1_000 : nativeUnit === "m" ? 1 : undefined;
  if (multiplier === undefined) return undefined;

  return (frame, context) => {
    for (const source of compiledSources) {
      const value = readSource(frame, source);
      if (typeof value === "number" && Number.isFinite(value)) {
        return setReading(reading, context, mapping, source.channel, value, value * multiplier);
      }
      if (typeof value !== "string") continue;
      const match = value.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(km|m)$/i);
      if (!match) continue;
      const amount = Number(match[1]);
      if (!Number.isFinite(amount)) continue;
      return setReading(reading, context, mapping, source.channel, value, amount * (match[2].toLowerCase() === "km" ? 1_000 : 1));
    }
    return undefined;
  };
}

export function readerFor(variable: TelemetryVariableDefinition, mapping: Exclude<Mapping, { kind: "unavailable" }>): Reader | undefined {
  const fields = variable.packetFields;
  const keyedSources: Record<string, readonly string[]> | undefined = Array.isArray(mapping.sources) ? undefined : (mapping.sources as Record<string, readonly string[]>);
  const keyedCollection = keyedSources !== undefined && variable.shape !== "structured";
  const ordering = keyedCollection ? (variable.ordering ?? Object.keys(keyedSources)) : undefined;
  const orderedSources = keyedSources && ordering?.map((key) => (sourcesForOrderingKey(keyedSources, key) ?? []).map(compileSource));
  const normalizedLateralSlip = variable.id === "tires.normalized-tire-slip-angle";
  if ((fields && fields.length > 1) || keyedCollection) {
    const count = normalizedLateralSlip ? 4 : Math.max(fields?.length ?? 0, ordering?.length ?? 0);
    const values = new Array<unknown>(count);
    const reading = {} as SourceReading;
    const observationKey = fields
      ? fields.map((field) => `TelemetryPacket.${String(field)}`).join("|")
      : Object.values(keyedSources ?? {})
          .flat()
          .join("|");
    return (frame, context) => {
      let available = 0;
      let firstSource = "";
      for (let index = 0; index < count; index += 1) {
        let value: unknown;
        let sourceChannel: string | undefined;
        if (normalizedLateralSlip && fields) {
          value = packetField(frame, fields[index + 1]);
          if (value !== undefined) sourceChannel = `TelemetryPacket.${String(fields[index + 1])}`;
        } else {
          if (fields && index < fields.length) {
            value = packetField(frame, fields[index]);
            if (value !== undefined) sourceChannel = `TelemetryPacket.${String(fields[index])}`;
          }
          if (value === undefined && mapping.kind !== "normalized" && orderedSources) {
            for (const source of orderedSources[index] ?? []) {
              value = readSource(frame, source);
              if (value !== undefined) {
                sourceChannel = source.channel;
                break;
              }
            }
          }
        }
        values[index] = value;
        if (value === undefined || sourceChannel === undefined) continue;
        available += 1;
        if (firstSource === "") firstSource = sourceChannel;
      }
      if (available === 0) return undefined;
      reading.value = values;
      reading.observation = context.observe(observationKey, values, mapping.freshness);
      reading.sourceChannel = firstSource;
      return reading;
    };
  }
  const field = fields?.[0];
  const compiledSources = sources(mapping).map(compileSource);
  const reading = {} as SourceReading;
  return (frame, context) => {
    if (field) {
      const value = packetField(frame, field);
      if (value !== undefined) {
        return setReading(reading, context, mapping, `TelemetryPacket.${String(field)}`, value);
      }
      if (mapping.kind === "normalized") return undefined;
    }
    for (const source of compiledSources) {
      const value = readSource(frame, source);
      if (value !== undefined) {
        return setReading(reading, context, mapping, source.channel, value);
      }
    }
    return undefined;
  };
}
