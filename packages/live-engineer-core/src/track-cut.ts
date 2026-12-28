// Car centre this far past the edge puts all four wheels off for a ~2 m wide car.
const CUT_MARGIN_M = 2;
const CUT_MIN_MPS = 15;
const CUT_MAX_MS = 4000;

export const CUT_INSIDE = 0;
export const CUT_ACTIVE = 1;
export const CUT_SPOILED = 2;

export interface CutSample { beyondM: number; speedMps: number; eligible: boolean; timeMs: number }

/** A cut is an excursion fully past a track edge that keeps racing speed and rejoins: `CUT_ACTIVE` followed by `CUT_INSIDE`. */
export function nextCutState(state: number, startMs: number, { beyondM, speedMps, eligible, timeMs }: CutSample): number {
  if (beyondM <= 0) return CUT_INSIDE;
  const racing = eligible && speedMps >= CUT_MIN_MPS;
  if (state === CUT_INSIDE) {
    if (beyondM < CUT_MARGIN_M) return CUT_INSIDE;
    return racing ? CUT_ACTIVE : CUT_SPOILED;
  }
  return state === CUT_ACTIVE && (!racing || timeMs - startMs > CUT_MAX_MS) ? CUT_SPOILED : state;
}

export class TrackCutCounter {
  private readonly excursions = new Map<string, { state: number; startMs: number }>();
  private readonly counts = new Map<string, number>();

  reset(): void {
    this.excursions.clear();
    this.counts.clear();
  }

  observe(carId: string, sample: CutSample): void {
    let excursion = this.excursions.get(carId);
    if (!excursion) {
      excursion = { state: CUT_INSIDE, startMs: 0 };
      this.excursions.set(carId, excursion);
    }
    const next = nextCutState(excursion.state, excursion.startMs, sample);
    if (excursion.state === CUT_INSIDE && next !== CUT_INSIDE) excursion.startMs = sample.timeMs;
    if (excursion.state === CUT_ACTIVE && next === CUT_INSIDE) this.counts.set(carId, this.countOf(carId) + 1);
    excursion.state = next;
  }

  countOf(carId: string): number {
    return this.counts.get(carId) ?? 0;
  }
}
