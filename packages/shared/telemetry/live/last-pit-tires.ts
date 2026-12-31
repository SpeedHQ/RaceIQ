type PerWheel<T> = Readonly<{ fl: T; fr: T; rl: T; rr: T }>;

export interface LastPitReading {
  /** Null for a tire the source reports no value for. */
  readonly wheels: PerWheel<number | null>;
  /**
   * Time since a value last changed. A later pit stop that measures identical values cannot be told apart,
   * so this is not the time since the measurement.
   */
  readonly unchangedForMs: number;
}

/** Tire readings the game only refreshes at pit stops. A missing group has no valid reading. */
export interface LastPitTires {
  readonly carcassMiddleC?: LastPitReading;
  /** Consumed fraction: 0 is new, 1 is fully worn. */
  readonly wear?: LastPitReading;
}
