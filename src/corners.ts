import { median } from "./math.ts";
import type { ResampledLap, TrackModel } from "./track.ts";

/**
 * detectCorners — corners are a property of the TRACK, not the driver, so we
 * detect them on the per-bin MEDIAN across clean laps of |steering|, never on
 * brake (an explicit fail condition: some corners here are taken with zero or
 * light brake). Detection is a hysteresis on that median profile; the apex is
 * the geometric peak of median |steering|, deliberately NOT the speed minimum
 * (which would measure the driver, not the corner).
 */

// A bin whose median |steering| exceeds this is unambiguously "in a corner".
// Straights on this stint sit at <=1 deg (median profile p50 = 0.30 deg) while
// every corner peaks in the tens of degrees. The detected corner COUNT is
// invariant for any enter threshold in [3, 8] deg (measured), so 8 sits at the
// safe top of that empty gap. Raising it past the smallest corner's peak would
// drop that corner; lowering toward 1 deg would let straight-line jitter in.
export const CORNER_ENTER_DEG = 8;

// The corner's angular EXTENT boundary (hysteresis low). Entry is where the
// median steering ramps up past this before the apex; exit is where it releases
// below it after the apex. 2 deg is clear of straight noise (<=1 deg) yet low
// enough to capture the turn-in and unwind. Below ~0.5 deg it would absorb
// straight jitter into the corner; above ~5 deg it would clip entry/exit.
export const CORNER_EXIT_DEG = 2;

// Exit also requires throttle to be genuinely reapplied. Throttle here is
// effectively bimodal (coast/brake near 0, on-power near 1); 0.8 cleanly means
// "back to power" rather than still trailing/modulating.
export const THROTTLE_REAPPLIED = 0.8;

// Corners whose gap is smaller than this are one complex, merged into a single
// corner. 10 bins ~= 42 m at 4.2 m/bin — shorter than the shortest real straight
// separating two distinct corners on this track.
export const MERGE_GAP_BINS = 10;

// A corner must span at least this many bins (~21 m) to be real; anything
// shorter is a steering twitch, not a corner.
export const MIN_SEGMENT_BINS = 5;

// Two corners "agree" across laps if their apexes land within this many bins
// (~21 m). Used only for the robustness metric, not for detection.
export const APEX_MATCH_BINS = 5;

export interface Corner {
  readonly id: string; // T1..Tn, ordered by position
  readonly entryBin: number;
  readonly apexBin: number;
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
}

export interface CornerDetection {
  readonly corners: readonly Corner[];
  /** Fraction of median-detected corners that also appear on each lap, averaged. */
  readonly perLapAgreement: number;
  readonly perLapCornerCounts: readonly number[];
  // Exposed for inspection / plotting.
  readonly medianSteering: readonly number[];
  readonly medianThrottle: readonly number[];
  readonly medianLatProxy: readonly number[];
}

interface Span {
  entry: number;
  apex: number;
  exit: number;
}

function perBinMedian(laps: readonly ResampledLap[], pick: (l: ResampledLap) => readonly number[]): number[] {
  const n = laps.length > 0 ? pick(laps[0]!).length : 0;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = median(laps.map((l) => pick(l)[i]!));
  return out;
}

/**
 * Core detection on a single |steering| profile (median or one lap). Returns
 * corner spans as {entry, apex, exit} bin indices.
 *   1. cores  = contiguous runs above CORNER_ENTER_DEG
 *   2. extend each core outward to CORNER_EXIT_DEG (entry ramp / exit release,
 *      the release additionally gated on throttle being reapplied)
 *   3. merge cores closer than MERGE_GAP_BINS
 *   4. drop spans shorter than MIN_SEGMENT_BINS
 *   5. apex = argmax of the steering profile within the span
 */
function detectSpans(str: readonly number[], thr: readonly number[]): Span[] {
  const n = str.length;

  // 1. cores above the enter threshold
  const cores: { start: number; end: number }[] = [];
  let i = 0;
  while (i < n) {
    if (str[i]! > CORNER_ENTER_DEG) {
      let j = i;
      while (j < n && str[j]! > CORNER_ENTER_DEG) j++;
      cores.push({ start: i, end: j - 1 });
      i = j;
    } else i++;
  }
  if (cores.length === 0) return [];

  // 2. extend each core to the exit threshold on both sides
  const spans: Span[] = cores.map((c) => {
    let entry = c.start;
    while (entry > 0 && str[entry - 1]! >= CORNER_EXIT_DEG) entry--;
    let exit = c.end;
    // release below the extent threshold AND throttle genuinely back on power
    while (exit < n - 1 && !(str[exit]! < CORNER_EXIT_DEG && thr[exit]! >= THROTTLE_REAPPLIED)) exit++;
    return { entry, apex: c.start, exit };
  });

  // 3. merge spans separated by less than MERGE_GAP_BINS
  const merged: Span[] = [];
  for (const s of spans) {
    const prev = merged[merged.length - 1];
    if (prev && s.entry - prev.exit < MERGE_GAP_BINS) {
      prev.exit = Math.max(prev.exit, s.exit);
    } else {
      merged.push({ ...s });
    }
  }

  // 4 + 5. drop short spans, set apex = argmax steering within the span
  const out: Span[] = [];
  for (const s of merged) {
    if (s.exit - s.entry + 1 < MIN_SEGMENT_BINS) continue;
    let apex = s.entry;
    for (let k = s.entry; k <= s.exit; k++) if (str[k]! > str[apex]!) apex = k;
    out.push({ entry: s.entry, apex, exit: s.exit });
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

  const spans = detectSpans(medianSteering, medianThrottle);
  const corners: Corner[] = spans.map((s, idx) => {
    let peakLat = 0;
    let minSpd = Infinity;
    for (let k = s.entry; k <= s.exit; k++) {
      if (medianLatProxy[k]! > peakLat) peakLat = medianLatProxy[k]!;
      if (medianSpeed[k]! < minSpd) minSpd = medianSpeed[k]!;
    }
    return {
      id: `T${idx + 1}`,
      entryBin: s.entry,
      apexBin: s.apex,
      exitBin: s.exit,
      entryPos: posGrid[s.entry]!,
      apexPos: posGrid[s.apex]!,
      exitPos: posGrid[s.exit]!,
      entryM: posGrid[s.entry]! * trackLength,
      apexM: posGrid[s.apex]! * trackLength,
      exitM: posGrid[s.exit]! * trackLength,
      lengthM: (posGrid[s.exit]! - posGrid[s.entry]!) * trackLength,
      apexSteeringDeg: medianSteering[s.apex]!,
      peakLatProxy: peakLat,
      minMedianSpeed: minSpd,
    };
  });

  // Robustness: run the identical detector on each lap alone and measure how many
  // median-corner apexes are reproduced (within APEX_MATCH_BINS) on that lap.
  const perLapSpans = laps.map((l) => detectSpans(l.absStr, l.thr));
  const perLapCornerCounts = perLapSpans.map((s) => s.length);
  let agreementSum = 0;
  for (const lapSpans of perLapSpans) {
    let matched = 0;
    for (const c of corners) {
      if (lapSpans.some((s) => Math.abs(s.apex - c.apexBin) <= APEX_MATCH_BINS)) matched++;
    }
    agreementSum += corners.length > 0 ? matched / corners.length : 1;
  }
  const perLapAgreement = laps.length > 0 ? agreementSum / laps.length : 1;

  return {
    corners,
    perLapAgreement,
    perLapCornerCounts,
    medianSteering,
    medianThrottle,
    medianLatProxy,
  };
}
