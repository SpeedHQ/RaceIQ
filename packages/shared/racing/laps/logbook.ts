/** One lap of a logbook visit. `time` is in seconds. */
export interface LogbookLap {
  id: number;
  time: number;
  valid: boolean;
}

/** One session of the driver's own circuit driving, with laps in lap-number order. */
export interface LogbookVisit {
  sessionId: number;
  trackId: string;
  carId: string;
  /** ISO 8601, UTC. */
  createdAt: string;
  laps: LogbookLap[];
}

/** `GET /api/logbook`: visits newest first. */
export interface LogbookResponse {
  visits: LogbookVisit[];
}
