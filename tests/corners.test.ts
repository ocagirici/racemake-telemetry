import { describe, expect, test } from "bun:test";
import { detectCorners } from "../src/corners.ts";
import type { ResampledLap, TrackModel } from "../src/track.ts";

const N = 120;

/** Triangular steering bump: peak `p` deg centred at bin `c`, half-width `w`. */
function bump(arr: number[], c: number, w: number, p: number): void {
  for (let i = 0; i < arr.length; i++) {
    const v = p * (1 - Math.abs(i - c) / w);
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
