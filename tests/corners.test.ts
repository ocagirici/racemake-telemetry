import { describe, expect, test } from "bun:test";
import { DEFAULT_PARAMS, detectCorners, detectSpans } from "../src/corners.ts";
import type { ResampledLap, TrackModel } from "../src/track.ts";

const N = 120;

/** Triangular steering bump: peak `p` deg centred at bin `c`, half-width `w`. */
function bump(arr: number[], c: number, w: number, p: number): void {
  for (let i = 0; i < arr.length; i++) {
    const v = p * (1 - Math.abs(i - c) / w);
    if (v > (arr[i] ?? 0)) arr[i] = Math.max(0, v);
  }
}

/** Triangular bump measured by CIRCULAR distance, so a bump at bin 0 wraps. */
function circularBump(arr: number[], c: number, w: number, p: number): void {
  const n = arr.length;
  for (let i = 0; i < n; i++) {
    const raw = Math.abs(i - c);
    const d = Math.min(raw, n - raw);
    const v = p * (1 - d / w);
    if (v > (arr[i] ?? 0)) arr[i] = Math.max(0, v);
  }
}

function makeLap(absStr: number[], thr: number[], spd: number[], brk: number[]): ResampledLap {
  return {
    segmentIndex: 0,
    lapField: 0,
    lapTimeMs: 73000,
    crossesGap: false,
    t: absStr.map((_, i) => i * 60),
    spd,
    absStr,
    brk,
    thr,
    gear: absStr.map(() => 4),
    tyreFL: absStr.map(() => 80),
    tyreFR: absStr.map(() => 80),
    tyreRL: absStr.map(() => 80),
    tyreRR: absStr.map(() => 80),
  };
}

function makeModel(absStr: number[], thr: number[], brk: number[]): TrackModel {
  const spd = absStr.map((s) => 250 - s); // speed dips where steering rises
  const posGrid = absStr.map((_, i) => (i + 0.5) / N);
  const lap = makeLap(absStr, thr, spd, brk);
  return { trackLength: 4000, posGrid, laps: [lap, lap, lap] };
}

describe("detectCorners: hysteresis on a synthetic steering profile", () => {
  test("finds the corners and places apex at the steering peak", () => {
    const str = new Array(N).fill(0);
    bump(str, 30, 10, 30);
    bump(str, 80, 10, 45);
    const thr = str.map((s) => (s < 2 ? 1 : 0)); // on-power on the straights
    const brk = str.map((s) => (s > 2 ? 0.6 : 0));
    const { corners } = detectCorners(makeModel(str, thr, brk));
    expect(corners).toHaveLength(2);
    expect(corners[0]!.id).toBe("T1");
    expect(corners[1]!.id).toBe("T2");
    // apex within a bin of the steering peaks (30 and 80)
    expect(Math.abs(corners[0]!.apexBin - 30)).toBeLessThanOrEqual(1);
    expect(Math.abs(corners[1]!.apexBin - 80)).toBeLessThanOrEqual(1);
    expect(corners[1]!.apexSteeringDeg).toBeGreaterThan(corners[0]!.apexSteeringDeg);
  });

  test("detects a ZERO-BRAKE corner (brake independence)", () => {
    const str = new Array(N).fill(0);
    bump(str, 60, 12, 33); // a 33-deg corner...
    const thr = str.map((s) => (s < 2 ? 1 : 0.3));
    const brk = new Array(N).fill(0); // ...taken with NO brake anywhere
    const { corners } = detectCorners(makeModel(str, thr, brk));
    expect(corners).toHaveLength(1);
    expect(corners[0]!.apexSteeringDeg).toBeGreaterThan(30);
  });

  test("does not create a corner from a sub-threshold steering twitch", () => {
    const str = new Array(N).fill(0);
    bump(str, 60, 2, 6); // narrow, peaks below the 8-deg enter threshold
    const thr = str.map(() => 1);
    const brk = new Array(N).fill(0);
    const { corners } = detectCorners(makeModel(str, thr, brk));
    expect(corners).toHaveLength(0);
  });
});

describe("detectCorners: merging", () => {
  test("merges two bumps closer than the merge gap into one corner", () => {
    const str = new Array(N).fill(0);
    bump(str, 58, 8, 30);
    bump(str, 66, 8, 30); // apexes 8 bins apart (< MERGE_GAP_BINS)
    const thr = str.map((s) => (s < 2 ? 1 : 0));
    const brk = str.map((s) => (s > 2 ? 0.5 : 0));
    const { corners } = detectCorners(makeModel(str, thr, brk));
    expect(corners).toHaveLength(1);
  });

  test("keeps two bumps separated by a real straight as two corners", () => {
    const str = new Array(N).fill(0);
    bump(str, 30, 8, 30);
    bump(str, 90, 8, 30); // 60 bins apart
    const thr = str.map((s) => (s < 2 ? 1 : 0));
    const brk = str.map((s) => (s > 2 ? 0.5 : 0));
    const { corners } = detectCorners(makeModel(str, thr, brk));
    expect(corners).toHaveLength(2);
  });
});

describe("detectCorners: robustness metric", () => {
  test("reports 100% agreement when every lap has the same corners", () => {
    const str = new Array(N).fill(0);
    bump(str, 30, 10, 30);
    bump(str, 80, 10, 40);
    const thr = str.map((s) => (s < 2 ? 1 : 0));
    const brk = str.map((s) => (s > 2 ? 0.5 : 0));
    const { perLapAgreement } = detectCorners(makeModel(str, thr, brk));
    expect(perLapAgreement).toBe(1);
  });
});

describe("detectCorners: threshold invariance (sweeps turn each constant into evidence)", () => {
  // A realistic 3-corner profile with ramps: peaks 50/80/60, well-separated by
  // straights, on a 200-bin grid. Detection is run directly (linear) so the
  // sweeps isolate the threshold's effect on the corner COUNT.
  const M = 200;
  const str = new Array(M).fill(0);
  bump(str, 40, 15, 50);
  bump(str, 100, 15, 80);
  bump(str, 160, 15, 60);
  const thr = str.map((s) => (s < 2 ? 1 : 0));

  test("corner count is constant across enter thresholds spanning the band", () => {
    // band is (straight noise, smallest peak) = (0, 50); sweep well inside it
    for (const enterDeg of [3, 8, 15, 25, 35, 45]) {
      expect(detectSpans(str, thr, { ...DEFAULT_PARAMS, enterDeg }).length).toBe(3);
    }
  });

  test("corner count is constant across exit thresholds", () => {
    for (const exitDeg of [0.5, 1, 2, 3, 4, 5]) {
      expect(detectSpans(str, thr, { ...DEFAULT_PARAMS, exitDeg }).length).toBe(3);
    }
  });

  test("corner count is constant across merge gaps below the inter-corner spacing", () => {
    // straights between these corners are ~31 bins; merge stays 3 until it exceeds that
    for (const mergeGapBins of [2, 5, 10, 20, 30]) {
      expect(detectSpans(str, thr, { ...DEFAULT_PARAMS, mergeGapBins }).length).toBe(3);
    }
  });
});

describe("detectCorners: track circularity", () => {
  test("a corner straddling the start/finish line is ONE corner, not two", () => {
    const str = new Array(N).fill(0);
    circularBump(str, 0, 12, 40); // corner centred on the wrap (bins ~108..11)
    const thr = str.map((s) => (s < 2 ? 1 : 0));
    const brk = str.map((s) => (s > 2 ? 0.5 : 0));
    const { corners } = detectCorners(makeModel(str, thr, brk));
    expect(corners).toHaveLength(1);
    // it genuinely wraps: entry is late in the lap, exit is early
    expect(corners[0]!.entryBin).toBeGreaterThan(corners[0]!.exitBin);
    // apex sits right at the s/f line
    const apexPos = corners[0]!.apexPos;
    expect(Math.min(apexPos, 1 - apexPos)).toBeLessThan(0.05);
  });
});

describe("detectCorners: bounded exit extension", () => {
  test("flags exitLowConfidence when throttle never returns to power (lift-and-coast)", () => {
    const str = new Array(N).fill(0);
    bump(str, 60, 12, 40);
    const thr = new Array(N).fill(0.5); // never reaches the 0.8 power gate
    const brk = new Array(N).fill(0);
    const { corners } = detectCorners(makeModel(str, thr, brk));
    expect(corners).toHaveLength(1);
    expect(corners[0]!.exitLowConfidence).toBe(true);
    // exit stopped at the steering release, NOT walked to the end of the array
    expect(corners[0]!.exitBin).toBeLessThan(N - 1);
  });
});
