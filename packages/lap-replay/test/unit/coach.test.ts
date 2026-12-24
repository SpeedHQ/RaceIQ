import { describe, expect, test } from "bun:test";
import type { WindowStats } from "../../ui/spectate-analytics";
import { coachVerdict } from "../../ui/dock-widgets/coach";

const section = (overrides: Partial<WindowStats>): WindowStats => ({
  time: null, grip: null, braking: null, throttle: null, apex: null, phases: null, coasting: null,
  shifts: null, balance: null, slip: null, ers: null, tires: null, ...overrides,
});

describe("corner coach", () => {
  test("describes what the faster lap did, whichever lap it is", () => {
    const quick = section({ time: 9.5, braking: { point: 120, peak: 1, release: 0.4 }, apex: { speed: 24, at: 180 }, throttle: { pickup: 0.6, partial: 0.2 }, coasting: { time: 0, distance: 0 } });
    const slow = section({ time: 9.9, braking: { point: 108, peak: 1, release: 0.5 }, apex: { speed: 22, at: 176 }, throttle: { pickup: 1.1, partial: 0.3 }, coasting: { time: 0.3, distance: 12 } });
    const findings = [{ kind: "throttle-sooner", amount: 0.5 }, { kind: "coast-less", amount: 0.3 }, { kind: "brake-later", amount: 12 }, { kind: "apex-faster", amount: 2 }];
    const aFaster = coachVerdict(quick, slow);
    expect(aFaster.faster).toBe("a");
    expect(aFaster.gap).toBeCloseTo(0.4, 6);
    expect(aFaster.findings.map(({ kind, amount }) => ({ kind, amount: Math.round(amount * 100) / 100 }))).toEqual(findings);
    const bFaster = coachVerdict(slow, quick);
    expect(bFaster.faster).toBe("b");
    expect(bFaster.findings.map(({ kind }) => kind)).toEqual(findings.map(({ kind }) => kind));
  });

  test("a faster lap can still brake earlier and be slower at the apex", () => {
    const verdict = coachVerdict(
      section({ time: 9.5, braking: { point: 100, peak: 1, release: 0.4 }, apex: { speed: 21, at: 170 } }),
      section({ time: 9.8, braking: { point: 110, peak: 1, release: 0.4 }, apex: { speed: 23, at: 170 } }),
    );
    expect(verdict.findings.map(({ kind }) => kind)).toEqual(["apex-slower", "brake-earlier"]);
  });

  test("the difference that explains the gain leads, even when a costly one is larger", () => {
    const { findings } = coachVerdict(
      section({ time: 9.5, braking: { point: 100, peak: 1, release: 0.4 }, throttle: { pickup: 0.2, partial: 0.2 } }),
      section({ time: 9.8, braking: { point: 130, peak: 1, release: 0.4 }, throttle: { pickup: 0.3, partial: 0.2 } }),
    );
    expect(findings.map(({ kind }) => kind)).toEqual(["throttle-sooner", "brake-earlier"]);
  });

  test("differences inside recording noise are not reported", () => {
    const verdict = coachVerdict(
      section({ time: 9.5, braking: { point: 102, peak: 1, release: 0.4 }, apex: { speed: 22.3, at: 170 }, throttle: { pickup: 0.52, partial: 0.2 } }),
      section({ time: 9.6, braking: { point: 100, peak: 1, release: 0.4 }, apex: { speed: 22, at: 170 }, throttle: { pickup: 0.5, partial: 0.2 } }),
    );
    expect(verdict.faster).toBe("a");
    expect(verdict.findings).toEqual([]);
  });

  test("equal times name no faster lap and missing times give no verdict", () => {
    expect(coachVerdict(section({ time: 9.5004 }), section({ time: 9.5 }))).toEqual({ faster: null, gap: 0, findings: [] });
    expect(coachVerdict(section({ time: 9.5 }), section({}))).toEqual({ faster: null, gap: null, findings: [] });
    expect(coachVerdict(section({ time: 9.5 }), undefined)).toEqual({ faster: null, gap: null, findings: [] });
  });

  test("a channel one lap did not record is left out", () => {
    const verdict = coachVerdict(
      section({ time: 9.5, braking: { point: 120, peak: 1, release: 0.4 }, throttle: { pickup: null, partial: 0.2 } }),
      section({ time: 9.9, throttle: { pickup: 1, partial: 0.2 } }),
    );
    expect(verdict.findings).toEqual([]);
  });
});
