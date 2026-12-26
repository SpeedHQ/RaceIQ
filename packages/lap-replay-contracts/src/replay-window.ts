/** `time` is seconds since lap start; `position` is the 0-1 fraction of the distance the lap recorded. */
export type ReplayWindowAxis = "time" | "position";

/** `POST /api/laps/replay-window`. */
export interface ReplayWindowRequest {
  /** 1 to 100 unique lap ids of one game and one track. */
  ids: number[];
  axis: ReplayWindowAxis;
  start: number;
  /** After `start`, by at most 30 seconds or 0.25 of a lap. */
  end: number;
}

export type ReplayWindowUnavailableReason = "not-found" | "no-telemetry" | "no-position" | "unreadable";

/** Base64 of little-endian typed arrays with `count` elements each. NaN marks an unavailable value. */
export interface ReplayWindowChannels {
  /** Float32, seconds since lap start. */
  timeS: string;
  /** Float32, 0-1 of the lap's recorded distance. */
  fraction: string;
  /** Float32, metres in canonical world space. */
  x: string;
  y: string;
  z: string;
  /** Float32, radians. */
  yaw: string;
  /** Float32, metres per second. */
  speed: string;
  /** Uint8, 0-255. */
  throttle: string;
  brake: string;
}

export interface ReplayWindowReadyLap {
  lapId: number;
  status: "ready";
  /** Seconds. */
  lapTime: number;
  count: number;
  channels: ReplayWindowChannels;
}

export interface ReplayWindowUnavailableLap {
  lapId: number;
  status: "unavailable";
  reason: ReplayWindowUnavailableReason;
}

export type ReplayWindowLap = ReplayWindowReadyLap | ReplayWindowUnavailableLap;

export interface ReplayWindowResponse {
  axis: ReplayWindowAxis;
  start: number;
  end: number;
  /** Same order as the requested ids. */
  laps: ReplayWindowLap[];
}
