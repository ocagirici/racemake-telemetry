import { describe, expect, test } from "bun:test";
import { compareLaps } from "../src/compare.ts";
import type { Corner, CornerDetection } from "../src/corners.ts";
import type { ResampledLap, TrackModel } from "../src/track.ts";

const N = 100;
const L = 4000;
const posGrid = Array.from({ length: N }, (_, i) => (i + 0.5) / N);
const binM = (bin: number) => posGrid[bin]! * L;

interface LapOpts {
  t: number[];
  spd?: number[];
  brk?: number[];
  thr?: number[];
  absStr?: number[];
  lapTimeMs?: number;
  crossesGap?: boolean;
  lapField?: number;
}
function makeLap(o: LapOpts): ResampledLap {
  const z = new Array(N).fill(0);
  return {
    segmentIndex: o.lapField ?? 0,
    lapField: o.lapField ?? 0,
    lapTimeMs: o.lapTimeMs ?? o.t[N - 1]!,
    crossesGap: o.crossesGap ?? false,
    t: o.t,
    spd: o.spd ?? new Array(N).fill(200),
    absStr: o.absStr ?? z,
    brk: o.brk ?? z,
    thr: o.thr ?? new Array(N).fill(1),
    gear: new Array(N).fill(4),
    tyreFL: new Array(N).fill(80),
    tyreFR: new Array(N).fill(80),
    tyreRL: new Array(N).fill(80),
    tyreRR: new Array(N).fill(80),
  };
}

function oneCorner(entry: number, apex: number, exit: number): CornerDetection {
  const corner: Corner = {
    id: "T1",
    entryBin: entry,
    apexBin: apex,
    exitBin: exit,
    entryPos: posGrid[entry]!,
    apexPos: posGrid[apex]!,
    exitPos: posGrid[exit]!,
    entryM: binM(entry),
    apexM: binM(apex),
    exitM: binM(exit),
    lengthM: binM(exit) - binM(entry),
    apexSteeringDeg: 30,
    peakLatProxy: 1,
    minMedianSpeed: 100,
    exitLowConfidence: false,
  };
  return {
    corners: [corner],
    perLapAgreement: 1,
    perLapCornerCounts: [1],
    medianSteering: new Array(N).fill(0),
    medianThrottle: new Array(N).fill(1),
    medianLatProxy: new Array(N).fill(0),
  };
}

/** best = uniform 10 ms/bin; worst = best plus `extra` ms accrued over [a,b]. */
function ramp(base: number[], a: number, b: number, extra: number): number[] {
  return base.map((v, i) => {
    if (i < a) return v;
    if (i > b) return v + extra;
    return v + (extra * (i - a)) / (b - a);
  });
}

describe("compareLaps: delta-time attribution", () => {
  const baseT = Array.from({ length: N }, (_, i) => i * 10);

  test("attributes the lost time to the corner where it was lost, and reconciles", () => {
    const best = makeLap({ t: baseT, lapField: 2 });
    const worst = makeLap({ t: ramp(baseT, 40, 60, 300), lapField: 3 });
    const model: TrackModel = { trackLength: L, posGrid, laps: [best, worst] };
    const loss = compareLaps(model, oneCorner(40, 50, 60), []);

    expect(loss.best.lapField).toBe(2);
    expect(loss.worst.lapField).toBe(3);
    expect(loss.totalDeltaMs).toBe(300);
    expect(loss.biggestLossCornerId).toBe("T1");

    const t1 = loss.attributions.find((a) => a.id === "T1")!;
    expect(t1.deltaMs).toBeCloseTo(300, 0);
    const straights = loss.attributions.filter((a) => a.kind === "straight");
    for (const s of straights) expect(Math.abs(s.deltaMs)).toBeLessThan(1);

    // pieces sum to the total exactly (final span absorbs the s/f sliver)
    const sum = loss.attributions.reduce((acc, a) => acc + a.deltaMs, 0);
    expect(sum).toBeCloseTo(loss.totalDeltaMs, 6);
  });

  test("corner diagnostic captures brake point, apex speed and throttle reapply", () => {
    const best = makeLap({
      t: baseT,
      lapField: 2,
      brk: withBrakeFrom(35),
      spd: withApexDip(50, 150),
      thr: withThrottleFrom(55),
    });
    const worst = makeLap({
      t: ramp(baseT, 40, 60, 300),
      lapField: 3,
      brk: withBrakeFrom(38), // brakes later (deeper)
      spd: withApexDip(50, 120), // slower apex
      thr: withThrottleFrom(58), // back to power later
    });
    const model: TrackModel = { trackLength: L, posGrid, laps: [best, worst] };
    const d = compareLaps(model, oneCorner(40, 50, 60), []).cornerDiagnostics[0]!;

    expect(d.brakePointBestM).toBeCloseTo(binM(35), 0);
    expect(d.brakePointWorstM).toBeCloseTo(binM(38), 0);
    expect(d.brakePointDeltaM!).toBeGreaterThan(0); // worst brakes later
    expect(d.minApexSpeedBest).toBe(150);
    expect(d.minApexSpeedWorst).toBe(120);
    expect(d.apexSpeedDelta).toBe(-30);
    expect(d.throttleReapplyDeltaM!).toBeGreaterThan(0); // worst gets to power later
  });

  test("flags low confidence when a recording gap overlaps the corner", () => {
    const best = makeLap({ t: baseT, lapField: 2 });
    const worst = makeLap({ t: ramp(baseT, 40, 60, 300), lapField: 3, crossesGap: true });
    const model: TrackModel = { trackLength: L, posGrid, laps: [best, worst] };
    const gapPos = posGrid[50]!; // inside T1
    const loss = compareLaps(model, oneCorner(40, 50, 60), [gapPos]);
    expect(loss.cornerDiagnostics[0]!.confidence).toBe("low");
  });
});

function withBrakeFrom(bin: number): number[] {
  return Array.from({ length: N }, (_, i) => (i >= bin && i <= 52 ? 0.6 : 0));
}
function withApexDip(apex: number, minSpd: number): number[] {
  return Array.from({ length: N }, (_, i) => (Math.abs(i - apex) <= 3 ? minSpd : 200));
}
function withThrottleFrom(bin: number): number[] {
  return Array.from({ length: N }, (_, i) => (i >= bin ? 1 : 0));
}
