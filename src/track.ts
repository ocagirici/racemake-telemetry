import type { Frame } from "./types.ts";
import { lerpAt, median } from "./math.ts";
import { GAP_MS, SANE_DPOS_MAX, SANE_DPOS_MIN } from "./repair.ts";
import type { Segment } from "./segment.ts";

/**
 * trackModel — turn repaired frames + segmentation into (a) a physical track
 * length in metres and (b) every clean lap resampled onto one common track-
 * position grid, so laps become directly comparable bin-for-bin.
 */

// Number of position bins. 1000 bins over a ~4.2 km track is ~4.2 m per bin,
// which is finer than any corner feature (tens of metres) and about the same as
// the raw sample spacing (~3 m at 200 km/h & 55 ms). So resampling neither
// invents detail nor discards it. Many more bins would leave gaps between raw
// samples that interpolation has to bridge; many fewer would smear corners.
export const BIN_COUNT = 1000;

export interface ResampledLap {
  readonly segmentIndex: number;
  readonly lapField: number;
  readonly lapTimeMs: number;
  readonly crossesGap: boolean;
  // Each array is BIN_COUNT long, aligned to the shared posGrid.
  readonly t: readonly number[]; // cumulative ms since the lap's s/f crossing
  readonly spd: readonly number[]; // km/h
  readonly absStr: readonly number[]; // |steering| degrees
  readonly brk: readonly number[]; // 0–1
  readonly thr: readonly number[]; // 0–1
  readonly gear: readonly number[];
  readonly tyreFL: readonly number[];
  readonly tyreFR: readonly number[];
  readonly tyreRL: readonly number[];
  readonly tyreRR: readonly number[];
}

export interface TrackModel {
  readonly trackLength: number; // metres
  readonly posGrid: readonly number[]; // BIN_COUNT bin-centre positions in [0,1)
  readonly laps: readonly ResampledLap[]; // one per clean racing lap
}

/**
 * Estimate track length L as the median of (v · dt / dpos) over "sane" frames:
 * distance covered = speed × time, and that distance equals dpos × L, so
 * L = (spd/3.6) · dt / dpos per frame. The median is robust to the frames we do
 * not want to trust — wraps (dpos ~ -1), the recording gap (dt huge), and near-
 * stationary frames (dpos ~ 0, unstable) are excluded by the same sane-dpos band
 * and gap filter the repair used, so a handful of survivors cannot bias L.
 */
export function estimateTrackLength(frames: readonly Frame[]): number {
  const samples: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    const dtS = (frames[i]!.ts - frames[i - 1]!.ts) / 1000;
    if (dtS <= 0 || dtS > GAP_MS / 1000) continue; // skip gaps
    const dpos = frames[i]!.pos - frames[i - 1]!.pos;
    if (dpos < SANE_DPOS_MIN || dpos > SANE_DPOS_MAX) continue; // skip wraps / stops
    samples.push((frames[i]!.spd / 3.6) * (dtS / dpos));
  }
  return median(samples);
}

/** Bin-centre positions: (i + 0.5)/N for i in [0, N). */
function makePosGrid(n: number): number[] {
  const grid: number[] = [];
  for (let i = 0; i < n; i++) grid.push((i + 0.5) / n);
  return grid;
}

/**
 * Resample one lap's frames onto the shared pos grid by linear interpolation.
 * Within a clean lap pos advances monotonically 0 -> ~1, so pos is a valid
 * interpolation axis. Cumulative time is measured from the lap's own s/f
 * crossing, making per-bin time directly comparable across laps.
 */
function resampleLap(frames: readonly Frame[], seg: Segment, posGrid: readonly number[]): ResampledLap {
  const n = seg.endIndex - seg.startIndex + 1;
  const pos = new Array<number>(n);
  const t = new Array<number>(n);
  const spd = new Array<number>(n);
  const absStr = new Array<number>(n);
  const brk = new Array<number>(n);
  const thr = new Array<number>(n);
  const gear = new Array<number>(n);
  const fl = new Array<number>(n);
  const fr = new Array<number>(n);
  const rl = new Array<number>(n);
  const rr = new Array<number>(n);
  const startTs = frames[seg.startIndex]!.ts;
  for (let k = 0; k < n; k++) {
    const f = frames[seg.startIndex + k]!;
    pos[k] = f.pos;
    t[k] = f.ts - startTs;
    spd[k] = f.spd;
    absStr[k] = Math.abs(f.str);
    brk[k] = f.brk;
    thr[k] = f.thr;
    gear[k] = f.gear;
    fl[k] = f.tyres.fl;
    fr[k] = f.tyres.fr;
    rl[k] = f.tyres.rl;
    rr[k] = f.tyres.rr;
  }
  const sample = (ys: readonly number[]) => posGrid.map((p) => lerpAt(pos, ys, p));
  return {
    segmentIndex: seg.index,
    lapField: seg.lapField,
    lapTimeMs: seg.lapTimeMs ?? NaN,
    crossesGap: seg.crossesGap,
    t: sample(t),
    spd: sample(spd),
    absStr: sample(absStr),
    brk: sample(brk),
    thr: sample(thr),
    gear: sample(gear),
    tyreFL: sample(fl),
    tyreFR: sample(fr),
    tyreRL: sample(rl),
    tyreRR: sample(rr),
  };
}

export function buildTrackModel(
  frames: readonly Frame[],
  segments: readonly Segment[],
  cleanLapIndices: readonly number[],
): TrackModel {
  const trackLength = estimateTrackLength(frames);
  const posGrid = makePosGrid(BIN_COUNT);
  const laps = cleanLapIndices.map((i) => resampleLap(frames, segments[i]!, posGrid));
  return { trackLength, posGrid, laps };
}
