export interface IRacingCompetitor {
  carIndex: number;
  driverId: string;
  driverName: string;
  carClassIdString: string;
  carClassName: string;
  pitStatus: "in_pit" | "out";
  trackLocationName: "not-in-world" | "off-track" | "pit-stall" | "approaching-pits" | "track";
  userId?: number;
  displayName?: string;
  carClassId?: number;
  carClassShortName?: string;
  isSpectator?: boolean;
  carIsPaceCar?: boolean;
  position: number;
  classPosition: number;
  lapsComplete: number;
  lastLapTime: number;
  bestLapTime: number;
  onPitRoad: boolean;
  trackLocation: number;
}

export interface IRacingExtendedData {
  sessionTick: number;
  sessionNum: number;
  sessionType: string;
  subSessionId?: number;
  driverCarIdx: number;
  playerCarClassId?: string;
  trackLengthM: number;
  lapDistanceM: number;
  lapDistancePct: number;
  /** Native current-lap timer before RaceIQ's physical-line correction. */
  sdkCurrentLapTime?: number;
  /** Native session-info sector layout; absent when the SDK did not publish it. */
  sectorStarts?: number[];
  onPitRoad: boolean;
  playerTrackSurface: number;
  /** Native irsdk_CarLeftRight occupancy code for spotter use. */
  carLeftRight?: number;
  sessionFlags?: number;
  sessionState?: number;
  sessionTimeRemain?: number;
  /** Native iRacing warning bitfield; absent when not captured. */
  engineWarnings?: number;
  /** Native mandatory pit repair timer in seconds. */
  pitRepairLeft?: number;
  /** Native optional pit repair timer in seconds. */
  pitOptRepairLeft?: number;
  carIdxPosition?: readonly number[];
  carIdxClassPosition?: readonly number[];
  /** Driver's session incident points; absent when not captured. */
  incidents?: number;
  trackWetness: number;
  pitTireTemperatureAvailable?: boolean;
  pitTireWearAvailable?: boolean;
  carName: string;
  carClassName: string;
  trackName: string;
  competitors?: readonly IRacingCompetitor[];
  competitorCarIndex?: readonly number[];
  competitorDriverId?: readonly string[];
  competitorDriverName?: readonly string[];
  competitorCarClassIdString?: readonly string[];
  competitorCarClassName?: readonly string[];
  competitorPitStatus?: readonly ("in_pit" | "out")[];
  competitorTrackLocationName?: readonly IRacingCompetitor["trackLocationName"][];
  competitorLapsComplete?: readonly number[];
  competitorLastLapTime?: readonly number[];
  competitorBestLapTime?: readonly number[];
  carIdxLap?: readonly number[];
  carIdxBestLapTime?: readonly number[];
}
