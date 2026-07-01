import { median } from "./math.ts";
import type { ResampledLap, TrackModel } from "./track.ts";

/**
 * detectCorners — corners are a property of the TRACK, not the driver, so we
 * detect them on the per-bin MEDIAN across clean laps of |steering|, never on
 * brake (an explicit fail condition: some corners here are taken with zero or
 * light brake). Detection is a hysteresis on that median profile; the apex is
 * the geometric peak of median |steering|, deliberately NOT the speed minimum
 * (which would measure the driver, not the corner).
 *
 * The pos grid is a CIRCLE. Before detection we rotate the profile so index 0
 * sits at the global minimum of a lightly-smoothed |steering| (guaranteed to be
 * on a straight), run detection linearly, then map bin indices back mod N. This
 * keeps a corner that straddles the start/finish line as one corner instead of
 * two. On this stint the s/f line is mid-straight (bins 0-2 and 997-999 are
 * 0.2-0.35 deg) so rotation changes nothing here — it is for generality.
 */

// A bin whose median |steering| exceeds this is unambiguously in a corner's core.
// The detected corner COUNT is invariant for any enter threshold in roughly
// [1, 34] deg on this stint: the LOWER bound is the straight-noise ceiling
// (straights sit at <=~1 deg, median profile p50 = 0.30 deg) and the UPPER bound
// is the smallest corner's peak (T2 tops out at 34.3 deg — at 35 deg the count
// drops to 6). 8 deg is simply a point comfortably inside that band. NB: this is
// not an "empty gap" — ~44 profile bins fall between 3 and 8 deg; the count is
// invariant there because those bins lie on the entry/exit RAMPS of corners
// already detected via their cores, not because the region is empty.
export const CORNER_ENTER_DEG = 8;

// The corner's angular EXTENT boundary (hysteresis low). Entry is where the
// median steering ramps up past this before the apex; exit is where it releases
// below it after the apex. Corner count is invariant across [0.5, 5] deg here.
// 2 deg is clear of straight noise (<=1 deg) yet low enough to capture turn-in
// and unwind; below ~0.5 deg it would absorb straight jitter into the corner,
// above ~5 deg it would clip the entry/exit ramps.
export const CORNER_EXIT_DEG = 2;

// Exit also requires throttle genuinely reapplied. Throttle here is effectively
// bimodal (coast/brake near 0, on-power near 1); 0.8 means "back to power"
// rather than still trailing/modulating.
export const THROTTLE_REAPPLIED = 0.8;

// Cap on how far past the steering-release point the exit search looks for
// throttle to come back on power. Needed because a wet / fuel-save stint may
// never reach 0.8 throttle after a corner, and without a cap the exit search
// would silently walk to the end of the array. On THIS stint throttle returns
// to power within 0 bins of steering release on every corner, so a "multiple of
// the observed release-to-power distance" degenerates to 0 and is useless; we
// instead size the cap by geometry — 40 bins ~= 168 m is far longer than any
// plausible lift-and-coast throttle return (tens of metres) yet well under the
// ~340 m straights, so a runaway search is caught long before it swallows the
// next straight. Beyond the cap the corner exits on steering release alone and
// is flagged `exitLowConfidence`.
export const EXIT_THROTTLE_MAX_BINS = 40;

// Corners whose gap is smaller than this are one complex, merged into a single
// corner. Count is invariant across [2, 40] bins here. 10 bins ~= 42 m at
// 4.2 m/bin — shorter than the shortest real straight separating two distinct
// corners on this track.
export const MERGE_GAP_BINS = 10;

// A corner must span at least this many bins (~21 m) to be real; anything
// shorter is a steering twitch, not a corner.
export const MIN_SEGMENT_BINS = 5;

// Two corners "agree" across laps if their apexes land within this many bins
// (~21 m). Used only for the robustness metric, not for detection.
export const APEX_MATCH_BINS = 5;

// Half-window for the moving average used to pick the rotation anchor. A little
// smoothing keeps a lucky single low bin inside a corner from being chosen; any
// straight is a valid anchor, so the exact value barely matters.
export const ROTATION_SMOOTH_BINS = 5;

export interface DetectParams {
  readonly enterDeg: number;
  readonly exitDeg: number;
  readonly throttleReapplied: number;
  readonly exitThrottleMaxBins: number;
  readonly mergeGapBins: number;
  readonly minSegmentBins: number;
}

export const DEFAULT_PARAMS: DetectParams = {
  enterDeg: CORNER_ENTER_DEG,
  exitDeg: CORNER_EXIT_DEG,
  throttleReapplied: THROTTLE_REAPPLIED,
  exitThrottleMaxBins: EXIT_THROTTLE_MAX_BINS,
  mergeGapBins: MERGE_GAP_BINS,
  minSegmentBins: MIN_SEGMENT_BINS,
};

export interface Corner {
  readonly id: string; // T1..Tn, ordered by position
  readonly entryBin: number;
  readonly apexBin: number;
  // exitBin/exitPos land on the first bin of the following straight that is both
  // off-steering and back on power — i.e. one bin past the corner proper. This
  // is the "corner is over, car is driving away" boundary, not the last bin the
  // driver is still turning.
  readonly exitBin: number;
  readonly entryPos: number;
  readonly apexPos: number;
  readonly exitPos: number;
  readonly entryM: number;
  readonly apexM: number;
  readonly exitM: number;
  readonly lengthM: number;
  readonly apexSteeringDeg: number; // peak median |steering| (defines the apex)
  readonly peakLatProxy: number; // peak median v^2*|steering| (secondary signal)
  readonly minMedianSpeed: number; // reported for context; NOT used to place the apex
  // true when throttle never returned to power within EXIT_THROTTLE_MAX_BINS of
  // the steering release, so the exit was placed on steering release alone.
  readonly exitLowConfidence: boolean;
}

export interface CornerDetection {
  readonly corners: readonly Corner[];
  /** Fraction of median-detected corners that also appear on each lap, averaged. */
  readonly perLapAgreement: number;
  readonly perLapCornerCounts: readonly number[];
  // Exposed for inspection / plotting (original, un-rotated coordinates).
  readonly medianSteering: readonly number[];
  readonly medianThrottle: readonly number[];
  readonly medianLatProxy: readonly number[];
  /**
   * Bin offset used to rotate the circular profile so index 0 sits on a straight
   * (rotated bin i corresponds to original bin (i + rotation) mod N). Exposed so
   * downstream (compareLaps) can tile/attribute in the SAME linear frame, where
   * every corner — including one over the start/finish line — is contiguous.
   */
  readonly rotation: number;
}

interface Span {
  entry: number;
  apex: number;
  exit: number;
  exitLowConfidence: boolean;
}

function perBinMedian(laps: readonly ResampledLap[], pick: (l: ResampledLap) => readonly number[]): number[] {
  const n = laps.length > 0 ? pick(laps[0]!).length : 0;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = median(laps.map((l) => pick(l)[i]!));
  return out;
}

/** Rotate so out[i] = arr[(i + rot) mod N]; index 0 becomes original index `rot`. */
function rotate(arr: readonly number[], rot: number): number[] {
  const n = arr.length;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = arr[(i + rot) % n]!;
  return out;
}

/** Circular moving-average argmin — a straight, used as the rotation anchor. */
function rotationAnchor(str: readonly number[], half: number): number {
  const n = str.length;
  if (n === 0) return 0;
  let best = 0;
  let bestVal = Infinity;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -half; k <= half; k++) sum += str[((i + k) % n + n) % n]!;
    if (sum < bestVal) {
      bestVal = sum;
      best = i;
    }
  }
  return best;
}

/**
 * Core detection on a single |steering| profile (already rotated so the array
 * boundary is a straight). Returns corner spans as bin indices.
 *   1. cores  = contiguous runs above enterDeg
 *   2. extend each core outward to exitDeg (entry ramp / exit release); the exit
 *      additionally waits for throttle back on power, but only within
 *      exitThrottleMaxBins of the steering release (else exit on release alone,
 *      flagged low-confidence)
 *   3. merge cores closer than mergeGapBins
 *   4. drop spans shorter than minSegmentBins
 *   5. apex = argmax of the steering profile within the span
 */
export function detectSpans(
  str: readonly number[],
  thr: readonly number[],
  params: DetectParams = DEFAULT_PARAMS,
): Span[] {
  const n = str.length;
  const { enterDeg, exitDeg, throttleReapplied, exitThrottleMaxBins, mergeGapBins, minSegmentBins } = params;

  // 1. cores above the enter threshold
  const cores: { start: number; end: number }[] = [];
  let i = 0;
  while (i < n) {
    if (str[i]! > enterDeg) {
      let j = i;
      while (j < n && str[j]! > enterDeg) j++;
      cores.push({ start: i, end: j - 1 });
      i = j;
    } else i++;
  }
  if (cores.length === 0) return [];

  // 2. extend each core to the exit threshold on both sides
  const spans: Span[] = cores.map((c) => {
    let entry = c.start;
    while (entry > 0 && str[entry - 1]! >= exitDeg) entry--;

    // steering release: first bin past the core where |steering| drops below exit
    let release = c.end;
    while (release < n - 1 && str[release]! >= exitDeg) release++;

    // wait for throttle back on power, bounded to exitThrottleMaxBins past release
    let exit = release;
    const limit = Math.min(n - 1, release + exitThrottleMaxBins);
    while (exit < limit && !(str[exit]! < exitDeg && thr[exit]! >= throttleReapplied)) exit++;
    let exitLowConfidence = false;
    if (!(str[exit]! < exitDeg && thr[exit]! >= throttleReapplied)) {
      exit = release; // throttle never came back on power within the cap
      exitLowConfidence = true;
    }
    return { entry, apex: c.start, exit, exitLowConfidence };
  });

  // 3. merge spans separated by less than mergeGapBins
  const merged: Span[] = [];
  for (const s of spans) {
    const prev = merged[merged.length - 1];
    if (prev && s.entry - prev.exit < mergeGapBins) {
      if (s.exit > prev.exit) {
        prev.exit = s.exit;
        prev.exitLowConfidence = s.exitLowConfidence; // flag follows the used exit
      }
    } else {
      merged.push({ ...s });
    }
  }

  // 4 + 5. drop short spans, set apex = argmax steering within the span
  const out: Span[] = [];
  for (const s of merged) {
    if (s.exit - s.entry + 1 < minSegmentBins) continue;
    let apex = s.entry;
    for (let k = s.entry; k <= s.exit; k++) if (str[k]! > str[apex]!) apex = k;
    out.push({ entry: s.entry, apex, exit: s.exit, exitLowConfidence: s.exitLowConfidence });
  }
  return out;
}

export function detectCorners(model: TrackModel): CornerDetection {
  const { laps, posGrid, trackLength } = model;
  const medianSteering = perBinMedian(laps, (l) => l.absStr);
  const medianThrottle = perBinMedian(laps, (l) => l.thr);
  // lateral-acceleration proxy v^2*|steering| (v in m/s), median across laps
  const medianLatProxy = perBinMedian(laps, (l) => l.absStr.map((s, i) => (l.spd[i]! / 3.6) ** 2 * s));
  const medianSpeed = perBinMedian(laps, (l) => l.spd);

  const n = medianSteering.length;
  const rot = rotationAnchor(medianSteering, ROTATION_SMOOTH_BINS);
  const toOrig = (rotatedBin: number) => (rotatedBin + rot) % n;

  // Detect in rotated space (array boundary is a straight), then map back mod N.
  const medianSpans = detectSpans(rotate(medianSteering, rot), rotate(medianThrottle, rot));

  interface Built extends Corner {}
  const built: Built[] = medianSpans.map((s) => {
    let peakLat = 0;
    let minSpd = Infinity;
    for (let k = s.entry; k <= s.exit; k++) {
      const o = toOrig(k);
      if (medianLatProxy[o]! > peakLat) peakLat = medianLatProxy[o]!;
      if (medianSpeed[o]! < minSpd) minSpd = medianSpeed[o]!;
    }
    const eO = toOrig(s.entry);
    const aO = toOrig(s.apex);
    const xO = toOrig(s.exit);
    return {
      id: "", // assigned after sorting by position
      entryBin: eO,
      apexBin: aO,
      exitBin: xO,
      entryPos: posGrid[eO]!,
      apexPos: posGrid[aO]!,
      exitPos: posGrid[xO]!,
      entryM: posGrid[eO]! * trackLength,
      apexM: posGrid[aO]! * trackLength,
      exitM: posGrid[xO]! * trackLength,
      // length from the contiguous rotated span, so a wrap corner measures right
      lengthM: ((s.exit - s.entry) / n) * trackLength,
      apexSteeringDeg: medianSteering[aO]!,
      peakLatProxy: peakLat,
      minMedianSpeed: minSpd,
      exitLowConfidence: s.exitLowConfidence,
    };
  });

  // Stable IDs T1..Tn ordered by track position.
  built.sort((a, b) => a.apexPos - b.apexPos);
  const corners: Corner[] = built.map((c, idx) => ({ ...c, id: `T${idx + 1}` }));

  // Robustness: run the identical detector on each lap alone (same rotation) and
  // measure how many median-corner apexes are reproduced within APEX_MATCH_BINS.
  // Comparison is in rotated space, where the boundary is a straight so linear
  // apex distance is safe.
  const perLapSpans = laps.map((l) => detectSpans(rotate(l.absStr, rot), rotate(l.thr, rot)));
  const perLapCornerCounts = perLapSpans.map((s) => s.length);
  let agreementSum = 0;
  for (const lapSpans of perLapSpans) {
    let matched = 0;
    for (const s of medianSpans) {
      if (lapSpans.some((ls) => Math.abs(ls.apex - s.apex) <= APEX_MATCH_BINS)) matched++;
    }
    agreementSum += medianSpans.length > 0 ? matched / medianSpans.length : 1;
  }
  const perLapAgreement = laps.length > 0 ? agreementSum / laps.length : 1;

  return {
    corners,
    perLapAgreement,
    perLapCornerCounts,
    medianSteering,
    medianThrottle,
    medianLatProxy,
    rotation: rot,
  };
}
