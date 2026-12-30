// Packet/native field mapping and catalog group construction.
import {
  CATEGORY_META,
} from "./semantic-definitions";
import {
  unavailable,
  memberPath,
  objectProperties,
  isStaticPlaceholder,
} from "./ast-discovery";
import type {
  AstNode,
  AvailableLink,
  CatalogGroup,
  FieldSet,
  GameId,
  GameLink,
  ParserOutput,
} from "./model";
import { SETUP_GROUP_DEFINITIONS } from "@raceiq/shared/racing/setups/catalog/groups";
import raceRoomSources from "@raceiq/game-raceroom/packet-sources.json" with { type: "json" };
import ams2Sources from "@raceiq/game-ams2/packet-sources.json" with { type: "json" };
const SOURCE_ROOTS: Partial<Record<GameId, Record<string, string>>> = {
  "f1-2025": {
    m: "F1.Motion",
    ct: "F1.CarTelemetry",
    ld: "F1.LapData",
    cs: "F1.CarStatus",
    cd: "F1.CarDamage",
    mx: "F1.MotionEx",
    sess: "F1.Session",
    header: "F1.Header",
  },
  acc: {
    PHYSICS: "ACC.Physics",
    GRAPHICS: "ACC.Graphics",
    STATIC: "ACC.Static",
  },
  "ac-evo": {
    PHYSICS: "AC-Evo.Physics",
    GRAPHICS: "AC-Evo.Graphics",
    STATIC: "AC-Evo.Static",
    PHYSICS_EVO: "AC-Evo.Physics",
    GRAPHICS_EVO: "AC-Evo.Graphics",
    STATIC_EVO: "AC-Evo.Static",
  },
  iracing: {
    session: "iRacing.SessionInfo",
    source: "iRacing.SourceFrame",
  },
  lmu: {
    telemetry: "LMU.Telemetry",
    scoringInfo: "LMU.ScoringInfo",
    scoring: "LMU.PlayerScoring",
  },
};

const RACEROOM_PACKET_SOURCES: Record<string, string[]> = raceRoomSources;

const AMS2_PACKET_SOURCES: Record<string, string[]> = {
  ...Object.fromEntries(Object.entries(ams2Sources).map(([field, source]) => [field, [source]])),
  Fuel: ["AMS2.mFuelLevel", "AMS2.mFuelCapacity"],
  DistanceTraveled: ["AMS2.mParticipantInfo.mCurrentLapDistance", "AMS2.mParticipantInfo.mLapsCompleted", "AMS2.mTrackLength"],
  nativeInputs: ["AMS2.mUnfilteredSteering", "AMS2.mUnfilteredThrottle", "AMS2.mUnfilteredBrake"],
  carId: ["AMS2.mCarName"],
  CarClass: ["AMS2.mCarClassName"],
  trackId: ["AMS2.mTrackLocation", "AMS2.mTrackVariation"],
  sessionUID: ["AMS2.SharedMemory.connectionEpoch", "AMS2.mSessionState", "AMS2.mCarName", "AMS2.mTrackLocation", "AMS2.mTrackVariation"],
};
// Offsets identify fields in the decrypted GT7 simulator interface datagram.
const gt7Packet = (...fields: string[]) => fields.map((field) => `GT7.Packet.${field}`);
const gt7Quaternion = gt7Packet("0x1c.rotationX", "0x20.rotationY", "0x24.rotationZ", "0x28.rotationW");
const gt7WheelSources = [
  ["FL", "0xa4", "0xb4", "0xc4", "0x60"],
  ["FR", "0xa8", "0xb8", "0xc8", "0x64"],
  ["RL", "0xac", "0xbc", "0xcc", "0x68"],
  ["RR", "0xb0", "0xc0", "0xd0", "0x6c"],
] as const;
const GT7_PACKET_SOURCES: Record<string, string[]> = {
  HandBrake: gt7Packet("0x8e.flags.handBrake"),
  Boost: gt7Packet("0x50.boost"),
  CurrentEngineRpm: gt7Packet("0x3c.engineRpm"),
  Fuel: gt7Packet("0x44.fuelLevel"),
  FuelCapacity: gt7Packet("0x48.fuelCapacity"),
  carId: gt7Packet("0x124.carId"),
  trackId: [...gt7Packet("0x04.positionX", "0x0c.positionZ", "0x4c.speed", "0x74.lapNumber", "0x76.totalLaps", "0x8e.flags", "0x124.carId", "0x15c.lapTimeMs"), "RaceIQ.SystemClock", "GT7.TrackSignatures"],
  Accel: gt7Packet("0x91.throttle"),
  Brake: gt7Packet("0x92.brake"),
  Clutch: gt7Packet("0xf4.clutch"),
  Gear: gt7Packet("0x90.gear.current"),
  AngularVelocityX: gt7Packet("0x2c.angularVelocityX"),
  AngularVelocityY: gt7Packet("0x30.angularVelocityY"),
  AngularVelocityZ: gt7Packet("0x34.angularVelocityZ"),
  Pitch: gt7Quaternion,
  Roll: gt7Quaternion,
  Yaw: gt7Quaternion,
  PositionX: gt7Packet("0x04.positionX"),
  PositionY: gt7Packet("0x08.positionY"),
  PositionZ: gt7Packet("0x0c.positionZ"),
  Speed: gt7Packet("0x4c.speed"),
  VelocityX: gt7Packet("0x10.velocityX"),
  VelocityY: gt7Packet("0x14.velocityY"),
  VelocityZ: gt7Packet("0x18.velocityZ"),
  IsRaceOn: gt7Packet("0x8e.flags.carOnTrack", "0x8e.flags.paused", "0x8e.flags.loading"),
  RacePosition: gt7Packet("0x84.positionField"),
  BestLap: gt7Packet("0x78.bestLapMs"),
  CurrentLap: [...gt7Packet("0x15c.lapTimeMs", "0x74.lapNumber", "0x8e.flags"), "RaceIQ.SystemClock"],
  DistanceTraveled: [...gt7Packet("0x4c.speed"), "RaceIQ.SystemClock"],
  LapNumber: gt7Packet("0x74.lapNumber"),
  LastLap: gt7Packet("0x7c.lastLapMs"),
  ...Object.fromEntries(gt7WheelSources.flatMap(([wheel, rotation, radius, suspension, temperature]) => [
    [`WheelRotationSpeed${wheel}`, gt7Packet(`${rotation}.wheelRotation.${wheel}`)],
    [`TireSlipRatio${wheel}`, gt7Packet(`${rotation}.wheelRotation.${wheel}`, `${radius}.wheelRadius.${wheel}`, "0x4c.speed")],
    [`SuspensionTravelM${wheel}`, gt7Packet(`${suspension}.suspensionTravel.${wheel}`)],
    [`TireTemp${wheel}`, gt7Packet(`${temperature}.tireTemperature.${wheel}`)],
  ])),
};
const PACKET_SOURCE_OVERRIDES: Partial<
  Record<GameId, Record<string, string[]>>
> = {
  raceroom: RACEROOM_PACKET_SOURCES,
  ams2: AMS2_PACKET_SOURCES,
  gt7: GT7_PACKET_SOURCES,
  "f1-2025": {
    CarOrdinal: ["F1.Participants.player.teamId"],
    WeatherType: ["f1.weatherType"],
    carId: ["F1.Participants.player.teamId"],
    NumCylinders: ["RaceIQ.ParserConstant.NumCylinders"],
  },
  acc: {
    carId: ["ACC.Static.carModel"],
    trackId: ["ACC.Static.track"],
  },
  "ac-evo": {
    driverActor: [
      "AC-Evo.Physics.isAIControlled",
      "AC-Evo.Graphics.player_car_id_a",
      "AC-Evo.Graphics.player_car_id_b",
      "AC-Evo.Graphics.focused_car_id_a",
      "AC-Evo.Graphics.focused_car_id_b",
    ],
    carId: ["AC-Evo.Graphics.car_model"],
    trackId: [
      "AC-Evo.Static.track",
      "AC-Evo.Static.track_configuration",
    ],
    TireTempFL: ["AC-Evo.Graphics.tyre_lf.tyre_temperature_center"],
    TireTempFR: ["AC-Evo.Graphics.tyre_rf.tyre_temperature_center"],
    TireTempRL: ["AC-Evo.Graphics.tyre_lr.tyre_temperature_center"],
    TireTempRR: ["AC-Evo.Graphics.tyre_rr.tyre_temperature_center"],
    TireSurfaceTempInnerFL: ["AC-Evo.Graphics.tyre_lf.tyre_temperature_right"],
    TireSurfaceTempInnerFR: ["AC-Evo.Graphics.tyre_rf.tyre_temperature_left"],
    TireSurfaceTempInnerRL: ["AC-Evo.Graphics.tyre_lr.tyre_temperature_right"],
    TireSurfaceTempInnerRR: ["AC-Evo.Graphics.tyre_rr.tyre_temperature_left"],
    TireSurfaceTempMiddleFL: ["AC-Evo.Graphics.tyre_lf.tyre_temperature_center"],
    TireSurfaceTempMiddleFR: ["AC-Evo.Graphics.tyre_rf.tyre_temperature_center"],
    TireSurfaceTempMiddleRL: ["AC-Evo.Graphics.tyre_lr.tyre_temperature_center"],
    TireSurfaceTempMiddleRR: ["AC-Evo.Graphics.tyre_rr.tyre_temperature_center"],
    TireSurfaceTempOuterFL: ["AC-Evo.Graphics.tyre_lf.tyre_temperature_left"],
    TireSurfaceTempOuterFR: ["AC-Evo.Graphics.tyre_rf.tyre_temperature_right"],
    TireSurfaceTempOuterRL: ["AC-Evo.Graphics.tyre_lr.tyre_temperature_left"],
    TireSurfaceTempOuterRR: ["AC-Evo.Graphics.tyre_rr.tyre_temperature_right"],
  },
  lmu: {
    DrsActive: ["LMU.Telemetry.rearFlapActivated"],
    BrakeTempFrontLeft: ["LMU.Telemetry.wheels.FL.brakeTemperature"],
    BrakeTempFrontRight: ["LMU.Telemetry.wheels.FR.brakeTemperature"],
    BrakeTempRearLeft: ["LMU.Telemetry.wheels.RL.brakeTemperature"],
    BrakeTempRearRight: ["LMU.Telemetry.wheels.RR.brakeTemperature"],
    CurrentEngineRpm: ["LMU.Telemetry.engineRpm"],
    EngineMaxRpm: ["LMU.Telemetry.engineMaxRpm"],
    Power: [
      "LMU.Telemetry.engineTorque",
      "LMU.Telemetry.engineRpm",
      "LMU.Telemetry.electricBoostMotorTorque",
      "LMU.Telemetry.electricBoostMotorRpm",
    ],
    Torque: [
      "LMU.Telemetry.engineTorque",
      "LMU.Telemetry.electricBoostMotorTorque",
    ],
    Fuel: ["LMU.Telemetry.fuel"],
    FuelCapacity: ["LMU.Telemetry.fuelCapacity"],
    CarClass: ["LMU.Telemetry.vehicleClass"],
    carId: [
      "LMU.Telemetry.vehicleModel",
      "LMU.Telemetry.vehicleName",
    ],
    trackId: [
      "LMU.ScoringInfo.trackName",
      "LMU.Telemetry.trackName",
    ],
    Accel: ["LMU.Telemetry.unfilteredThrottle"],
    Brake: ["LMU.Telemetry.unfilteredBrake"],
    Clutch: ["LMU.Telemetry.unfilteredClutch"],
    Gear: ["LMU.Telemetry.gear"],
    Steer: ["LMU.Telemetry.unfilteredSteering"],
    AccelerationX: ["LMU.Telemetry.localAcceleration.x"],
    AccelerationY: ["LMU.Telemetry.localAcceleration.y"],
    AccelerationZ: ["LMU.Telemetry.localAcceleration.z"],
    AngularVelocityX: ["LMU.Telemetry.localRotation.x"],
    AngularVelocityY: ["LMU.Telemetry.localRotation.y"],
    AngularVelocityZ: ["LMU.Telemetry.localRotation.z"],
    Pitch: ["LMU.Telemetry.orientation"],
    Roll: ["LMU.Telemetry.orientation"],
    Yaw: ["LMU.Telemetry.orientation"],
    PositionX: ["LMU.Telemetry.position.x"],
    PositionY: ["LMU.Telemetry.position.y"],
    PositionZ: ["LMU.Telemetry.position.z"],
    VelocityX: ["LMU.Telemetry.localVelocity.x"],
    VelocityY: ["LMU.Telemetry.localVelocity.y"],
    VelocityZ: ["LMU.Telemetry.localVelocity.z"],
    Speed: ["LMU.Telemetry.localVelocity"],
    IsRaceOn: ["LMU.ScoringInfo.inRealtime"],
    RacePosition: ["LMU.PlayerScoring.place"],
    sessionUID: [
      "LMU.Generic.gameVersion",
      "LMU.Generic.startSessionEvent",
      "LMU.ScoringInfo.session",
      "LMU.ScoringInfo.trackName",
      "LMU.Telemetry.vehicleModel",
    ],
    BestLap: ["LMU.PlayerScoring.bestLapTime"],
    CurrentLap: [
      "LMU.Telemetry.elapsedTime",
      "LMU.Telemetry.lapStartElapsedTime",
    ],
    CurrentRaceTime: ["LMU.Telemetry.elapsedTime"],
    LapNumber: ["LMU.Telemetry.lapNumber"],
    LastLap: ["LMU.PlayerScoring.lastLapTime"],
    AirTemp: ["LMU.ScoringInfo.ambientTemperature"],
    RainPercent: ["LMU.ScoringInfo.raining"],
    TrackTemp: ["LMU.ScoringInfo.trackTemperature"],
    WeatherType: [
      "LMU.ScoringInfo.raining",
      "LMU.ScoringInfo.cloudCoverage",
    ],
    SuspensionTravelMFL: ["LMU.Telemetry.wheels.FL.suspensionDeflection"],
    SuspensionTravelMFR: ["LMU.Telemetry.wheels.FR.suspensionDeflection"],
    SuspensionTravelMRL: ["LMU.Telemetry.wheels.RL.suspensionDeflection"],
    SuspensionTravelMRR: ["LMU.Telemetry.wheels.RR.suspensionDeflection"],
    TireTempFL: ["LMU.Telemetry.wheels.FL.temperature"],
    TireTempFR: ["LMU.Telemetry.wheels.FR.temperature"],
    TireTempRL: ["LMU.Telemetry.wheels.RL.temperature"],
    TireTempRR: ["LMU.Telemetry.wheels.RR.temperature"],
    TireCarcassAverageTempFL: ["LMU.Telemetry.wheels.FL.tireCarcassTemperature"],
    TireCarcassAverageTempFR: ["LMU.Telemetry.wheels.FR.tireCarcassTemperature"],
    TireCarcassAverageTempRL: ["LMU.Telemetry.wheels.RL.tireCarcassTemperature"],
    TireCarcassAverageTempRR: ["LMU.Telemetry.wheels.RR.tireCarcassTemperature"],
    TireSurfaceTempInnerFL: ["LMU.Telemetry.wheels.FL.temperature.right"],
    TireSurfaceTempInnerFR: ["LMU.Telemetry.wheels.FR.temperature.left"],
    TireSurfaceTempInnerRL: ["LMU.Telemetry.wheels.RL.temperature.right"],
    TireSurfaceTempInnerRR: ["LMU.Telemetry.wheels.RR.temperature.left"],
    TireSurfaceTempMiddleFL: ["LMU.Telemetry.wheels.FL.temperature.middle"],
    TireSurfaceTempMiddleFR: ["LMU.Telemetry.wheels.FR.temperature.middle"],
    TireSurfaceTempMiddleRL: ["LMU.Telemetry.wheels.RL.temperature.middle"],
    TireSurfaceTempMiddleRR: ["LMU.Telemetry.wheels.RR.temperature.middle"],
    TireSurfaceTempOuterFL: ["LMU.Telemetry.wheels.FL.temperature.left"],
    TireSurfaceTempOuterFR: ["LMU.Telemetry.wheels.FR.temperature.right"],
    TireSurfaceTempOuterRL: ["LMU.Telemetry.wheels.RL.temperature.left"],
    TireSurfaceTempOuterRR: ["LMU.Telemetry.wheels.RR.temperature.right"],
    TireSlipCombinedFL_2: [
      "LMU.Telemetry.wheels.FL.longitudinalPatchVelocity",
      "LMU.Telemetry.wheels.FL.longitudinalGroundVelocity",
      "LMU.Telemetry.wheels.FL.lateralPatchVelocity",
    ],
    TireCombinedSlipFL: [
      "LMU.Telemetry.wheels.FL.longitudinalPatchVelocity",
      "LMU.Telemetry.wheels.FL.longitudinalGroundVelocity",
      "LMU.Telemetry.wheels.FL.lateralPatchVelocity",
    ],
    TireCombinedSlipFR: [
      "LMU.Telemetry.wheels.FR.longitudinalPatchVelocity",
      "LMU.Telemetry.wheels.FR.longitudinalGroundVelocity",
      "LMU.Telemetry.wheels.FR.lateralPatchVelocity",
    ],
    TireCombinedSlipRL: [
      "LMU.Telemetry.wheels.RL.longitudinalPatchVelocity",
      "LMU.Telemetry.wheels.RL.longitudinalGroundVelocity",
      "LMU.Telemetry.wheels.RL.lateralPatchVelocity",
    ],
    TireCombinedSlipRR: [
      "LMU.Telemetry.wheels.RR.longitudinalPatchVelocity",
      "LMU.Telemetry.wheels.RR.longitudinalGroundVelocity",
      "LMU.Telemetry.wheels.RR.lateralPatchVelocity",
    ],
    TirePressureFrontLeft: ["LMU.Telemetry.wheels.FL.pressureKpa"],
    TirePressureFrontRight: ["LMU.Telemetry.wheels.FR.pressureKpa"],
    TirePressureRearLeft: ["LMU.Telemetry.wheels.RL.pressureKpa"],
    TirePressureRearRight: ["LMU.Telemetry.wheels.RR.pressureKpa"],
    TireSlipAngleFL: [
      "LMU.Telemetry.wheels.FL.lateralPatchVelocity",
      "LMU.Telemetry.wheels.FL.longitudinalGroundVelocity",
    ],
    TireSlipAngleFR: [
      "LMU.Telemetry.wheels.FR.lateralPatchVelocity",
      "LMU.Telemetry.wheels.FR.longitudinalGroundVelocity",
    ],
    TireSlipAngleRL: [
      "LMU.Telemetry.wheels.RL.lateralPatchVelocity",
      "LMU.Telemetry.wheels.RL.longitudinalGroundVelocity",
    ],
    TireSlipAngleRR: [
      "LMU.Telemetry.wheels.RR.lateralPatchVelocity",
      "LMU.Telemetry.wheels.RR.longitudinalGroundVelocity",
    ],
    TireSlipRatioFL: [
      "LMU.Telemetry.wheels.FL.longitudinalPatchVelocity",
      "LMU.Telemetry.wheels.FL.longitudinalGroundVelocity",
    ],
    TireSlipRatioFR: [
      "LMU.Telemetry.wheels.FR.longitudinalPatchVelocity",
      "LMU.Telemetry.wheels.FR.longitudinalGroundVelocity",
    ],
    TireSlipRatioRL: [
      "LMU.Telemetry.wheels.RL.longitudinalPatchVelocity",
      "LMU.Telemetry.wheels.RL.longitudinalGroundVelocity",
    ],
    TireSlipRatioRR: [
      "LMU.Telemetry.wheels.RR.longitudinalPatchVelocity",
      "LMU.Telemetry.wheels.RR.longitudinalGroundVelocity",
    ],
    TireWearFL: ["LMU.Telemetry.wheels.FL.wear"],
    TireWearFR: ["LMU.Telemetry.wheels.FR.wear"],
    TireWearRL: ["LMU.Telemetry.wheels.RL.wear"],
    TireWearRR: ["LMU.Telemetry.wheels.RR.wear"],
    WheelOnRumbleStripFL: ["LMU.Telemetry.wheels.FL.surfaceType"],
    WheelOnRumbleStripFR: ["LMU.Telemetry.wheels.FR.surfaceType"],
    WheelOnRumbleStripRL: ["LMU.Telemetry.wheels.RL.surfaceType"],
    WheelOnRumbleStripRR: ["LMU.Telemetry.wheels.RR.surfaceType"],
    WheelRotationSpeedFL: ["LMU.Telemetry.wheels.FL.rotation"],
    WheelRotationSpeedFR: ["LMU.Telemetry.wheels.FR.rotation"],
    WheelRotationSpeedRL: ["LMU.Telemetry.wheels.RL.rotation"],
    WheelRotationSpeedRR: ["LMU.Telemetry.wheels.RR.rotation"],
  },
};

const UNAVAILABLE_PACKET_FIELDS: Partial<
  Record<GameId, Record<string, string>>
> = {
  "f1-2025": {
    DrivetrainType:
      "F1 parser emits a fixed drivetrain enum rather than a simulator-provided vehicle value.",
    IsRaceOn:
      "F1 parser emits constant 1 rather than a distinct simulator race-active value.",
  },
  acc: {
    DrivetrainType:
      "ACC parser assumes rear-wheel drive rather than reading drivetrain from shared memory.",
    TireTemp:
      "ACC exposes only core tire temperature; its legacy TireTemp field must not be labeled as surface temperature.",
    TireSurfaceTempInner:
      "ACC reserves this shared-memory field but does not populate it.",
    TireSurfaceTempMiddle:
      "ACC reserves this shared-memory field but does not populate it.",
    TireSurfaceTempOuter:
      "ACC reserves this shared-memory field but does not populate it.",
  },
  "ac-evo": {
    DrivetrainType:
      "AC Evo parser assumes rear-wheel drive rather than reading drivetrain from shared memory.",
  },
  iracing: {
    DrivetrainType:
      "iRacing normalizer emits a fixed drivetrain enum rather than a source-frame value.",
    TireTemp:
      "iRacing TireTemp aliases the middle carcass band; use the named carcass bands.",
    TireCarcassTemp:
      "iRacing TireCarcassTemp averages three carcass bands and is not equivalent to a single core temperature.",
  },
  lmu: {
    DrivetrainType:
      "LMU normalizer emits a fixed rear-wheel-drive enum rather than a source value.",
  },
};

function nativeSources(
  gameId: GameId,
  node: AstNode | undefined,
  variables: Map<string, AstNode>,
  seen = new Set<string>(),
): string[] {
  if (!node) return [];
  const sources = new Set<string>();
  const roots = SOURCE_ROOTS[gameId] ?? {};

  function resolveVariableMember(
    root: string,
    members: readonly string[],
  ): AstNode | undefined {
    let current = variables.get(root);
    for (const member of members) {
      while (
        current &&
        [
          "TSAsExpression",
          "TSSatisfiesExpression",
          "TypeCastExpression",
          "ParenthesizedExpression",
        ].includes(current.type)
      ) {
        current = current.expression;
      }
      if (current?.type !== "ObjectExpression") return undefined;
      current = objectProperties(current).get(member);
    }
    return current;
  }

  function inspect(current: unknown): void {
    if (!current || typeof current !== "object") return;
    const value = current as AstNode;

    if (
      value.type === "CallExpression" &&
      value.callee?.type === "Identifier" &&
      ["scalar", "booleanValue", "bool"].includes(value.callee.name) &&
      value.arguments?.[1]?.type === "StringLiteral"
    ) {
      sources.add(`iRacing.${value.arguments[1].value}`);
    }

    if (value.type === "MemberExpression" || value.type === "OptionalMemberExpression") {
      const path = memberPath(value);
      if (path) {
        const [root, ...rest] = path.split(".");
        if (roots[root] && rest.length > 0) {
          if (gameId === "iracing" && root === "source" && rest.join(".") === "values") return;
          sources.add(`${roots[root]}.${rest.join(".").replace(/\.offset$/, "")}`);
          return;
        }
        if (rest.length > 0) {
          const resolved = resolveVariableMember(root, rest);
          if (resolved) {
            inspect(resolved);
            return;
          }
        }
      }
    }

    if (value.type === "Identifier" && variables.has(value.name) && !seen.has(value.name)) {
      seen.add(value.name);
      inspect(variables.get(value.name));
      return;
    }

    for (const [key, child] of Object.entries(value)) {
      if (
        key === "loc" ||
        key === "leadingComments" ||
        key === "trailingComments" ||
        key === "innerComments"
      ) {
        continue;
      }
      if (Array.isArray(child)) {
        for (const item of child) inspect(item);
      } else {
        inspect(child);
      }
    }
  }

  inspect(node);
  return [...sources].filter(
    (source) =>
      !source.endsWith(".offset") &&
      !/\.(readFloatLE|readInt32LE|readUInt)/.test(source),
  );
}

function specialIRacingSources(field: string): string[] | undefined {
  if (field === "TimestampMS") return ["iRacing.SessionTime"];
  if (field === "driverActor") return [
    "iRacing.SessionInfo.DriverInfo.DriverCarIdx", "iRacing.SessionInfo.DriverInfo.Drivers[].CarIdx", "iRacing.SessionInfo.DriverInfo.Drivers[].UserID",
  ];
  if (field === "CurrentLap") return [
    "iRacing.SessionInfo.subSessionId", "iRacing.SessionInfo.sessionId", "iRacing.SessionInfo.sessionNum",
    "iRacing.Lap", "iRacing.SessionTime", "iRacing.LapCurrentLapTime",
  ];
  const rawWheel = field.match(
    /(FL|FR|RL|RR|FrontLeft|FrontRight|RearLeft|RearRight)$/,
  )?.[1];
  const wheel = rawWheel
    ? {
        FL: "FL",
        FR: "FR",
        RL: "RL",
        RR: "RR",
        FrontLeft: "FL",
        FrontRight: "FR",
        RearLeft: "RL",
        RearRight: "RR",
      }[rawWheel]
    : undefined;
  if (!wheel) return undefined;
  const corner = { FL: "LF", FR: "RF", RL: "LR", RR: "RR" }[wheel];
  if (field.startsWith("TireWear")) {
    return ["L", "M", "R"].map((band) => `iRacing.${corner}wear${band}`);
  }
  if (field.startsWith("TirePressure")) {
    return [`iRacing.${corner}coldPressure`];
  }
  if (field.startsWith("TireTemp") || field.startsWith("TireCarcassTemp")) {
    const band = field.includes("Left")
      ? ["L"]
      : field.includes("Middle")
        ? ["M"]
        : field.includes("Right")
          ? ["R"]
          : ["L", "M", "R"];
    return band.map((part) => `iRacing.${corner}tempC${part}`);
  }
  return undefined;
}

function expressionText(output: ParserOutput, node: AstNode): string {
  if (typeof node.start !== "number" || typeof node.end !== "number") return "";
  return output.source.slice(node.start, node.end).replace(/\s+/g, " ").trim();
}

function expandedExpressionText(
  output: ParserOutput,
  node: AstNode,
  seen = new Set<string>(),
): string {
  const expressions = [expressionText(output, node)];
  let candidate = node;
  while (
    candidate &&
    [
      "TSAsExpression",
      "TSSatisfiesExpression",
      "TypeCastExpression",
      "ParenthesizedExpression",
    ].includes(candidate.type)
  ) {
    candidate = candidate.expression;
  }
  if (candidate?.type === "Identifier") {
    const initializer = output.variables.get(candidate.name);
    if (initializer && !seen.has(candidate.name)) {
      seen.add(candidate.name);
      expressions.push(expandedExpressionText(output, initializer, seen));
    }
  }
  return [...new Set(expressions.filter(Boolean))].join(" => ");
}

function packetNativeMetadata(
  gameId: GameId,
  key: string,
  canonicalUnit: string,
): { nativeUnit: string; normalization?: string } {
  if (gameId === "gt7") {
    if (key === "HandBrake") return { nativeUnit: "flag", normalization: "handbrake flag set ? 255 : 0" };
    if (key === "Clutch") return { nativeUnit: "ratio", normalization: "clamp to 0..1, multiply by 255 and round" };
    if (key === "BestLap" || key === "LastLap") return { nativeUnit: "ms", normalization: "max(0, packet lap time in ms) / 1000" };
    if (key === "CurrentLap") return { nativeUnit: "ms", normalization: "valid format-C lap time, otherwise elapsed capture time while active, divided by 1000" };
  }
  if (gameId === "ams2") {
    if (key === "TirePressure") return { nativeUnit: "kPa", normalization: "kilopascals / 6.894757" };
    if (["Accel", "Brake", "Clutch", "Steer"].includes(key)) return {
      nativeUnit: "ratio",
      normalization: key === "Steer" ? "clamp to -1..1, multiply by 127 and round" : "clamp to 0..1, multiply by 255 and round",
    };
    if (key === "CarClass") return { nativeUnit: "text", normalization: "stable RaceIQ ID from the native class name; zero when unavailable or colliding" };
    if (key === "Fuel") return { nativeUnit: "fraction and L", normalization: "native fuel fraction * capacity litres" };
    if (key === "carId" || key === "trackId") return { nativeUnit: "text", normalization: "UTF-8 FNV-1a hash of the native car name or joined circuit and layout names, masked to a positive 31-bit integer and represented as a string" };
  }
  if (gameId === "fm-2023" && key.startsWith("TireTemp")) {
    return {
      nativeUnit: "°F",
      normalization: "(fahrenheit - 32) * 5 / 9",
    };
  }
  if (gameId === "f1-2025" && key === "Speed") {
    return { nativeUnit: "km/h", normalization: "kilometres per hour / 3.6" };
  }
  if ((gameId === "acc" || gameId === "ac-evo") && key === "Speed") {
    return { nativeUnit: "km/h", normalization: "kilometres per hour / 3.6" };
  }
  if (
    (gameId === "acc" || gameId === "ac-evo") &&
    ["BestLap", "LastLap", "CurrentLap"].includes(key)
  ) {
    return { nativeUnit: "ms", normalization: "milliseconds / 1000" };
  }
  if (
    (gameId === "acc" || gameId === "ac-evo") &&
    ["Accel", "Brake", "Steer"].includes(key)
  ) {
    return {
      nativeUnit: "ratio",
      normalization: key === "Steer" ? "ratio * 127 and round" : "ratio * 255 and round",
    };
  }
  if (gameId === "f1-2025" && ["Accel", "Brake", "Steer"].includes(key)) {
    return {
      nativeUnit: "ratio",
      normalization: key === "Steer" ? "ratio * 127 and round" : "ratio * 255 and round",
    };
  }
  if (gameId === "f1-2025" && key === "Clutch") {
    return { nativeUnit: "%", normalization: "percentage * 2.55 and round" };
  }
  if (gameId === "iracing" && ["Accel", "Brake", "Clutch"].includes(key)) {
    return { nativeUnit: "%", normalization: "0-1 SDK value * 255 and round" };
  }
  if (gameId === "iracing" && key === "Speed") {
    return {
      nativeUnit: "m/s",
      normalization: "clamp native m/s speed to non-negative canonical m/s",
    };
  }
  if (gameId === "iracing" && key === "Steer") {
    return {
      nativeUnit: "rad",
      normalization: "steering angle / steering maximum, clamp to -1..1, then * 127",
    };
  }
  if (gameId === "iracing" && key === "TireWear") {
    return {
      nativeUnit: "% tread remaining",
      normalization: "1 - minimum(left, middle, right tread remaining)",
    };
  }
  if (gameId === "iracing" && key === "TirePressure") {
    return { nativeUnit: "kPa", normalization: "kilopascals * 0.1450377377" };
  }
  return { nativeUnit: canonicalUnit };
}


const PACKET_DERIVED_FIELDS: Partial<Record<GameId, readonly string[]>> = {
  gt7: ["CurrentLap", "DistanceTraveled", "TireSlipRatio", "Yaw", "Pitch", "Roll", "trackId"],
  iracing: ["CurrentLap", "DistanceTraveled", "TireWear"],
  "f1-2025": ["Power", "TireCombinedSlip"],
};

function isPacketSemanticDerivation(
  gameId: GameId,
  key: string,
  expressions: readonly string[],
): boolean {
  if (PACKET_DERIVED_FIELDS[gameId]?.includes(key)) return true;
  return expressions.some((expression) =>
    /integrateDistance|tireWear|sector boundary|lap start/i.test(
      expression,
    ),
  );
}

function isPacketRepresentationNormalization(
  gameId: GameId,
  key: string,
  native: { normalization?: string },
  expressions: readonly string[],
): boolean {
  if (native.normalization) return true;
  if (
    (gameId === "acc" || gameId === "ac-evo") &&
    (key === "carId" || key === "trackId")
  ) {
    return true;
  }
  return expressions.some((expression) =>
    /input255|canonicalGear|clamp|positiveOrUndefined|Math\.(?:round|trunc)|Boolean\(|===|!==|\?/.test(
      expression,
    ),
  );
}

function classifyPacketMapping(
  gameId: GameId,
  key: string,
  native: { normalization?: string },
  expressions: readonly string[],
): AvailableLink["kind"] {
  if (
    (gameId === "acc" && key === "WeatherType") ||
    (gameId === "f1-2025" && key === "WheelRotationSpeed")
  ) {
    return "simplified";
  }
  if (isPacketSemanticDerivation(gameId, key, expressions)) return "derived";
  if (
    isPacketRepresentationNormalization(gameId, key, native, expressions)
  ) {
    return "normalized";
  }
  if (
    expressions.some((expression) =>
      /[+\-*/?:]|Math\./.test(expression),
    )
  ) {
    return "derived";
  }
  return "direct";
}

function packetGameLink(
  gameId: GameId,
  set: FieldSet,
  output: ParserOutput,
  unit: string,
): GameLink {
  if (gameId === "iracing" && (/^Tire.*Temp/.test(set.key) || set.key === "TirePressure")) {
    return unavailable(
      "source-not-provided",
      "iRacing reports tire temperatures only as pit snapshots and cold pressure as a setup value, not live tire telemetry. Raw SDK values remain available for source inspection.",
    );
  }
  const explicitlyUnavailable = UNAVAILABLE_PACKET_FIELDS[gameId]?.[set.key];
  if (explicitlyUnavailable) {
    return unavailable("parser-placeholder", explicitlyUnavailable);
  }
  if (gameId === "acc" && set.key === "TireWear") {
    return unavailable(
      "source-not-populated",
      "ACC Shared Memory v1.8.12 reserves tyreWear[4] but explicitly marks it unused; live pages report zero.",
    );
  }
  if (
    (gameId === "acc" || gameId === "ac-evo") &&
    set.key === "CurrentRaceTime"
  ) {
    return unavailable(
      "parser-placeholder",
      `${gameId} currently copies current-lap time into CurrentRaceTime; no distinct session elapsed time is populated.`,
    );
  }
  const fields = set.fields;
  if (fields.every((field) => isStaticPlaceholder(output.properties.get(field)))) {
    return unavailable(
      "parser-placeholder",
      `${gameId} parser fills this value with a placeholder because source does not provide it.`,
    );
  }

  const setSourceOverride = PACKET_SOURCE_OVERRIDES[gameId]?.[set.key];
  const sourcesByField = fields.map((field) => {
    const fieldSourceOverride =
      PACKET_SOURCE_OVERRIDES[gameId]?.[field] ?? setSourceOverride;
    if (fieldSourceOverride) return fieldSourceOverride;
    if (gameId === "fm-2023") return [`ForzaDataOut.${field}`];
    if (gameId === "iracing") {
      const special = specialIRacingSources(field);
      if (special) return special;
    }
    return nativeSources(
      gameId,
      output.properties.get(field),
      output.variables,
    );
  });
  let allSources = [...new Set(sourcesByField.flat())];
  if (allSources.length === 0) {
    allSources = fields.map((field) =>
      field === "TimestampMS"
        ? "RaceIQ.SystemClock"
        : `RaceIQ.ParserState.${field}`,
    );
    for (const [index, sources] of sourcesByField.entries()) {
      if (sources.length === 0) sources.push(allSources[index]);
    }
  }
  const expressions = fields.map((field) => {
    const value = output.properties.get(field);
    return value ? expandedExpressionText(output, value) : "";
  });
  const native = packetNativeMetadata(gameId, set.key, unit);
  const mappingKind = classifyPacketMapping(gameId, set.key, native, expressions);
  const sourceShape =
    set.shape === "per-wheel"
      ? Object.fromEntries(
          ["FL", "FR", "RL", "RR"].map((wheel, index) => [
            wheel,
            sourcesByField[index],
          ]),
        )
      : allSources;
  const normalization =
    native.normalization ?? [...new Set(expressions)].join(" | ");
  let description =
    allSources.length > 0
      ? `${gameId} maps ${allSources.length} native source channel${allSources.length === 1 ? "" : "s"} into this value.`
      : `${gameId} provides this value from parser/session state.`;
  let limitations: readonly string[] | undefined;
  if (gameId === "acc" && set.key === "WeatherType") {
    description =
      "Infers wet weather from rain-tyre selection rather than observing weather directly.";
    limitations = [
      "Rain-tyre selection is a lossy weather proxy and cannot distinguish dry conditions or weather intensity.",
    ];
  } else if (gameId === "f1-2025" && set.key === "WheelRotationSpeed") {
    description =
      "Estimates wheel angular speed using an assumed 0.36 m radius and falls back to vehicle speed when per-wheel motion is unavailable.";
    limitations = [
      "Assumed wheel radius and vehicle-speed fallback cannot preserve actual per-wheel rotation.",
    ];
  }

  return {
    kind: mappingKind,
    nativeUnit: native.nativeUnit,
    sources: sourceShape,
    freshness:
      gameId === "f1-2025" && set.key === "NumCylinders"
        ? "static"
        : gameId === "iracing" && /Tire.*Temp|TireWear|TirePressure/.test(set.key)
        ? "pit-snapshot"
        : "continuous",
    ...(normalization && mappingKind !== "direct" ? { normalization } : {}),
    description,
    ...(limitations ? { limitations } : {}),
  };
}

function nativeFuelUnit(gameId: GameId): string {
  if (gameId === "fm-2023" || gameId === "f1-2025") return "fraction";
  return "L";
}

function ensureCategoryGroups(groups: Map<string, CatalogGroup>): void {
  for (const [id, [label, description]] of Object.entries(CATEGORY_META)) {
    groups.set(id, { id, label, description, children: [] });
  }
  groups.set("tire.temperature", {
    id: "tire.temperature",
    label: "Tire temperature",
    description:
      "Temperature measurements for each tire, from representative values down to carcass and tread-surface detail.",
    parentId: "tires",
    canonicalUnit: "°C",
    children: [],
  });
  groups.set("tire.temperature.carcass", {
    id: "tire.temperature.carcass",
    label: "Carcass temperature",
    description:
      "Internal tire temperatures. Sources may provide one core value or multiple carcass bands.",
    parentId: "tire.temperature",
    canonicalUnit: "°C",
    children: [],
  });
  groups.set("tire.temperature.surface", {
    id: "tire.temperature.surface",
    label: "Surface temperature",
    description:
      "Tread-surface temperatures, either representative or split into inner, middle, and outer bands.",
    parentId: "tire.temperature",
    canonicalUnit: "°C",
    children: [],
  });
  groups.set("weather.configured", {
    id: "weather.configured",
    label: "Configured weather",
    description: "Weather values configured for session, distinct from current measured conditions.",
    parentId: "weather",
    children: [],
  });
  groups.set("engine.shift-light", {
    id: "engine.shift-light",
    label: "Shift-light thresholds",
    description: "Engine-speed thresholds controlling staged shift-light indicators.",
    parentId: "engine",
    canonicalUnit: "rpm",
    children: [],
  });
  groups.set("motion.driver-head-position", {
    id: "motion.driver-head-position",
    label: "Driver head position",
    description: "Driver head location relative to vehicle reference frame.",
    parentId: "motion",
    canonicalUnit: "m",
    children: [],
  });
  groups.set("diagnostics.camera", {
    id: "diagnostics.camera",
    label: "Camera state",
    description: "Simulator camera groups, definitions, and active focus state.",
    parentId: "diagnostics",
    children: [],
  });
  groups.set("diagnostics.radio", {
    id: "diagnostics.radio",
    label: "Radio state",
    description: "Simulator radio selection, channels, permissions, and transmit state.",
    parentId: "diagnostics",
    children: [],
  });
  groups.set("identity.track", {
    id: "identity.track",
    label: "Track identity",
    description: "Track name, configuration, dimensions, and source identifiers.",
    parentId: "identity",
    children: [],
  });
  groups.set("race.competitor", {
    id: "race.competitor",
    label: "Competitors",
    description: "Per-competitor identity, live timing, and classified results.",
    parentId: "race",
    children: [],
  });
  groups.set("race.competitor.identity", {
    id: "race.competitor.identity",
    label: "Competitor identity",
    description: "Driver, team, vehicle, and class fields for each competitor.",
    parentId: "race.competitor",
    children: [],
  });
  groups.set("race.competitor.results", {
    id: "race.competitor.results",
    label: "Competitor results",
    description: "Running and classified race-result fields for each competitor.",
    parentId: "race.competitor",
    children: [],
  });
  groups.set("race.competitor.timing", {
    id: "race.competitor.timing",
    label: "Competitor timing",
    description: "Lap times, gaps, and split times for each competitor.",
    parentId: "race.competitor",
    canonicalUnit: "s",
    children: [],
  });
  groups.set("race.pit-service", {
    id: "race.pit-service",
    label: "Pit service",
    description: "Requested pit work, tire changes, fuel addition, and repair state.",
    parentId: "race",
    children: [],
  });
  groups.set("timing.sector", {
    id: "timing.sector",
    label: "Sector timing",
    description:
      "Native sector detail and comparable RaceIQ sector values, preserving variable sector counts.",
    parentId: "timing",
    children: [],
  });
  groups.set("timing.sector.layout", {
    id: "timing.sector.layout",
    label: "Sector layout",
    description: "Ordered sector identifiers and lap-position boundaries.",
    parentId: "timing.sector",
    children: [],
  });
  groups.set("timing.sector.current-lap", {
    id: "timing.sector.current-lap",
    label: "Current lap sectors",
    description: "Sector timing values for lap currently in progress.",
    parentId: "timing.sector",
    canonicalUnit: "s",
    children: [],
  });
  groups.set("timing.sector.last-lap", {
    id: "timing.sector.last-lap",
    label: "Last lap sectors",
    description: "Sector timing values for most recently completed lap.",
    parentId: "timing.sector",
    canonicalUnit: "s",
    children: [],
  });
  groups.set("timing.sector.lap-history", {
    id: "timing.sector.lap-history",
    label: "Per-lap sector history",
    description: "Sector timing keyed to specific completed lap numbers.",
    parentId: "timing.sector",
    canonicalUnit: "s",
    children: [],
  });
  groups.set("timing.sector.competitor-best", {
    id: "timing.sector.competitor-best",
    label: "Competitor best sectors",
    description: "Best sector times for every competitor in field.",
    parentId: "race.competitor.timing",
    canonicalUnit: "s",
    children: [],
  });
  groups.set("timing.sector.competitor-last", {
    id: "timing.sector.competitor-last",
    label: "Competitor last sectors",
    description: "Most recent sector times for every competitor in field.",
    parentId: "race.competitor.timing",
    canonicalUnit: "s",
    children: [],
  });
  for (const group of SETUP_GROUP_DEFINITIONS) {
    groups.set(group.id, {
      ...group,
      children: [],
    });
  }
}

function attachChild(groups: Map<string, CatalogGroup>, parentId: string, childId: string): void {
  const parent = groups.get(parentId);
  if (!parent) throw new Error(`Missing parent group ${parentId}`);
  if (!parent.children.includes(childId)) parent.children.push(childId);
}
export {
  packetGameLink,
  nativeFuelUnit,
  ensureCategoryGroups,
  attachChild,
};
