const POINTS = 1024;
const MAX_LEARN_STEP = 0.05;
const SEARCH_POINTS = 40;
const MAX_OFFSET_M = 25;

interface PathPoint {
  fraction: number;
  x: number;
  z: number;
}

/** Where the lap runs in world coordinates, learned from the player's own driving, for games that give the other cars only as coordinates. */
export class PlayerPath {
  private readonly xs = new Float64Array(POINTS).fill(NaN);
  private readonly zs = new Float64Array(POINTS).fill(NaN);
  private previous: PathPoint | null = null;

  reset(): void {
    this.xs.fill(NaN);
    this.zs.fill(NaN);
    this.previous = null;
  }

  /** A null fraction, as in the pits, interrupts the path. */
  learn(fraction: number | null, x: number, z: number): void {
    const { previous } = this;
    if (fraction === null || !Number.isFinite(x) || !Number.isFinite(z)) {
      this.previous = null;
      return;
    }
    if (previous?.fraction === fraction) return;
    const current = { fraction, x, z };
    this.previous = current;
    if (previous) this.drawBetween(previous, current);
  }

  private drawBetween(previous: PathPoint, { fraction, x, z }: PathPoint): void {
    const driven = fraction - previous.fraction < -0.5 ? fraction + 1 - previous.fraction : fraction - previous.fraction;
    if (driven <= 0 || driven > MAX_LEARN_STEP) return;
    for (let point = Math.ceil(previous.fraction * POINTS); point <= (previous.fraction + driven) * POINTS; point++) {
      const share = (point / POINTS - previous.fraction) / driven;
      this.xs[point % POINTS] = previous.x + share * (x - previous.x);
      this.zs[point % POINTS] = previous.z + share * (z - previous.z);
    }
  }

  /** The lap fraction nearest to a position, or null where the player has not driven. Looks around `near` first, so parallel stretches are not confused. */
  locate(x: number, z: number, near: number | null): number | null {
    const around = near === null ? null : this.nearest(x, z, Math.floor(near * POINTS) - SEARCH_POINTS, 2 * SEARCH_POINTS);
    return around ?? this.nearest(x, z, 0, POINTS);
  }

  private nearest(x: number, z: number, first: number, count: number): number | null {
    let closest = MAX_OFFSET_M ** 2;
    let found: number | null = null;
    for (let step = 0; step < count; step++) {
      const from = (first + step + POINTS) % POINTS;
      const to = (from + 1) % POINTS;
      const dx = this.xs[to]! - this.xs[from]!;
      const dz = this.zs[to]! - this.zs[from]!;
      const length = dx * dx + dz * dz;
      if (!(length > 0)) continue;
      const share = Math.min(1, Math.max(0, ((x - this.xs[from]!) * dx + (z - this.zs[from]!) * dz) / length));
      const offset = (this.xs[from]! + share * dx - x) ** 2 + (this.zs[from]! + share * dz - z) ** 2;
      if (offset >= closest) continue;
      closest = offset;
      found = ((from + share) / POINTS) % 1;
    }
    return found;
  }
}
