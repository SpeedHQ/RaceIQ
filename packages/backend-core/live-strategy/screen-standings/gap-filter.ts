import { ROUNDING } from "./validate";

const LINE_GAPS = 5;
const LINE_MIN_GAPS = 3;
const LINE_MAX_AGE_MS = 12_000;
const LINE_TOLERANCE_S = 0.5;
const AGREEMENT_S = 0.3;

interface Gap { atMs: number; gapS: number }

/** The value of a least-squares line through the gaps. */
function predictGap(gaps: readonly Gap[], atMs: number): number {
  const meanT = gaps.reduce((sum, gap) => sum + gap.atMs, 0) / gaps.length;
  const meanG = gaps.reduce((sum, { gapS }) => sum + gapS, 0) / gaps.length;
  let covariance = 0;
  let variance = 0;
  for (const gap of gaps) {
    covariance += (gap.atMs - meanT) * (gap.gapS - meanG);
    variance += (gap.atMs - meanT) ** 2;
  }
  return meanG + (variance > 0 ? covariance / variance : 0) * (atMs - meanT);
}

/** Holds back a gap that leaves the car's recent trend until the next read confirms it. */
export class GapFilter {
  private accepted: Gap[] = [];
  private held: Gap | null = null;

  get isHolding(): boolean {
    return this.held !== null;
  }

  get latest(): Gap | null {
    return this.accepted.at(-1) ?? null;
  }

  add(gapS: number | null, atMs: number): void {
    if (gapS === null) {
      this.held = null;
      return;
    }
    const gap = { atMs, gapS };
    const recent = this.accepted.filter((entry) => entry.atMs >= atMs - LINE_MAX_AGE_MS);
    if (this.held && Math.abs(gapS - this.held.gapS) <= AGREEMENT_S + ROUNDING) this.accept([this.held, gap]);
    else if (this.fits(recent, gap)) this.accept([...recent, gap]);
    else this.held = gap;
  }

  private accept(gaps: readonly Gap[]): void {
    this.accepted = gaps.slice(-LINE_GAPS);
    this.held = null;
  }

  private fits(recent: readonly Gap[], { atMs, gapS }: Gap): boolean {
    if (recent.length >= LINE_MIN_GAPS) return Math.abs(gapS - predictGap(recent, atMs)) <= LINE_TOLERANCE_S + ROUNDING;
    const previous = this.held ? undefined : recent.at(-1);
    return previous !== undefined && Math.abs(gapS - previous.gapS) <= AGREEMENT_S + ROUNDING;
  }
}
