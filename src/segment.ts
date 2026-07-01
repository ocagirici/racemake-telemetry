import type { Frame } from "./types.ts";
import { mad, median } from "./math.ts";
import { GAP_MS } from "./repair.ts";

/**
 * segmentLaps() — cut the frame stream at start/finish crossings and classify
 * each segment. A segment is a "racing lap" only if it passes three INDEPENDENT
 * tests (coverage, continuity, pace); we never trust the recorder's `lap` field,
 * we only cross-check against it and report disagreements.
 */

// A lap boundary is a backward jump in pos. Observed dp populations on this
// stint cluster tightly at ~+0.0007 (normal advance) and at ~-1.0 (the wrap);
// there is nothing in between, so any threshold in that gap is equivalent.
// -0.5 is the midpoint and maximally robust to either cluster drifting.
export const WRAP_DP_THRESHOLD = -0.5;

// Coverage epsilon. A real lap's first sample sits within a frame or two of the
// s/f line (pos ~0) and its last sample just before it (pos ~1). At 0.0007 dpos
// and 55 ms cadence that is well under 0.01, while the out-lap starts at pos 0.4
// and the in-lap ends at 0.42 — both an order of magnitude outside 0.01. Shrink
// it below ~0.005 and honest laps whose first frame lands a bit late would fail.
export const COVERAGE_EPS = 0.01;

// Continuity epsilon: the largest backward pos step we treat as jitter rather
// than a real discontinuity (spin / unrepaired glitch). Normal advance is
// +0.0007; the one real back-jump was -0.02. 0.01 sits between them. After
// repair no backward steps remain on a clean lap, so this mainly catches spins.
export const CONTINUITY_EPS = 0.01;

// Racing-pace test: no 2 s window may average below 30 km/h. A car at racing
// pace never crawls for two continuous seconds; an in-lap braking to a stop, or
// a mid-lap spin, does. 30 km/h is far under the slowest cornering speed seen
// here (~100+ km/h) yet above a pit-crawl, so its exact value is not sensitive.
export const PACE_WINDOW_MS = 2000;
export const PACE_MIN_SPEED = 30;

// A complete lap whose time deviates from the field by more than this many MADs
// is "complete but suspect" — reported, not silently dropped. 3 MAD is the
// standard robust-outlier bound; on this stint the worst lap is only 0.9 MAD
// off, so all four laps are mutually consistent and none is flagged.
export const LAPTIME_SUSPECT_MAD = 3;

export type SegmentKind =
  | "out-lap" // partial: recording began mid-track
  | "in-lap" // partial: stint ended before the s/f line
  | "racing-lap" // complete, passes all three tests
  | "suspect-lap" // complete but lap time is a statistical outlier
  | "anomalous"; // full coverage but failed continuity or pace (e.g. a spin)

export interface LapTests {
  readonly fullCoverage: boolean;
  readonly continuity: boolean;
  readonly racingPace: boolean;
}

export interface Segment {
  readonly index: number; // ordinal among segments, 0-based
  readonly startIndex: number; // first frame index (inclusive)
  readonly endIndex: number; // last frame index (inclusive)
  readonly startTs: number;
  readonly endTs: number;
  readonly startPos: number;
  readonly endPos: number;
  readonly frameCount: number;
  readonly lapField: number; // the recorder's lap value for this segment (untrusted)
  readonly tests: LapTests;
  readonly isComplete: boolean; // passes all three tests
  readonly kind: SegmentKind;
  readonly lapTimeMs: number | null; // s/f-to-s/f time, only for complete laps
  readonly suspect: boolean;
  readonly crossesGap: boolean; // a recording gap falls inside this segment
  readonly notes: readonly string[];
}

export interface SegmentationResult {
  readonly segments: readonly Segment[];
  /** Segment ordinals that are clean racing laps — the input to all downstream analysis. */
  readonly cleanLapIndices: readonly number[];
  readonly lapTimeMedianMs: number;
  readonly lapTimeMadMs: number;
}

interface RawSegment {
  startIndex: number;
  endIndex: number;
}

/** Cut at every wrap (dp < WRAP_DP_THRESHOLD). */
function cutAtWraps(frames: readonly Frame[]): RawSegment[] {
  const segs: RawSegment[] = [];
  if (frames.length === 0) return segs;
  let start = 0;
  for (let i = 1; i < frames.length; i++) {
    const dp = frames[i]!.pos - frames[i - 1]!.pos;
    if (dp < WRAP_DP_THRESHOLD) {
      segs.push({ startIndex: start, endIndex: i - 1 });
      start = i;
    }
  }
  segs.push({ startIndex: start, endIndex: frames.length - 1 });
  return segs;
}

function fullCoverage(frames: readonly Frame[], s: RawSegment): boolean {
  const first = frames[s.startIndex]!.pos;
  const last = frames[s.endIndex]!.pos;
  return first < COVERAGE_EPS && last > 1 - COVERAGE_EPS;
}

function continuity(frames: readonly Frame[], s: RawSegment): boolean {
  for (let i = s.startIndex + 1; i <= s.endIndex; i++) {
    if (frames[i]!.pos - frames[i - 1]!.pos < -CONTINUITY_EPS) return false;
  }
  return true;
}

/**
 * Any trailing 2 s window whose mean speed is below PACE_MIN_SPEED fails the
 * test. The window is kept to at most PACE_WINDOW_MS of history ending at frame
 * i; we only judge it once the segment has accumulated a full 2 s of history (so
 * a genuinely 2 s-wide sample exists). Judging on "2 s of history available"
 * rather than "window spans exactly 2 s" avoids a discrete-cadence off-by-one:
 * at 55 ms steps a window is 1980 ms or 2035 ms, almost never exactly 2000 ms.
 */
function racingPace(frames: readonly Frame[], s: RawSegment): boolean {
  let winStart = s.startIndex;
  let sum = 0;
  let count = 0;
  for (let i = s.startIndex; i <= s.endIndex; i++) {
    sum += frames[i]!.spd;
    count++;
    while (frames[i]!.ts - frames[winStart]!.ts > PACE_WINDOW_MS && winStart < i) {
      sum -= frames[winStart]!.spd;
      count--;
      winStart++;
    }
    const haveFullWindow = frames[i]!.ts - frames[s.startIndex]!.ts >= PACE_WINDOW_MS;
    if (haveFullWindow && count > 0 && sum / count < PACE_MIN_SPEED) return false;
  }
  return true;
}

export function segmentLaps(frames: readonly Frame[]): SegmentationResult {
  const raw = cutAtWraps(frames);

  // First pass: run the three tests and compute provisional lap times so we can
  // derive the median/MAD needed for the suspect check.
  interface Pass1 {
    seg: RawSegment;
    tests: LapTests;
    isComplete: boolean;
    lapTimeMs: number | null;
    crossesGap: boolean;
  }
  const pass1: Pass1[] = raw.map((seg, i) => {
    const tests: LapTests = {
      fullCoverage: fullCoverage(frames, seg),
      continuity: continuity(frames, seg),
      racingPace: racingPace(frames, seg),
    };
    const isComplete = tests.fullCoverage && tests.continuity && tests.racingPace;
    // A complete lap is timed s/f-to-s/f: from this segment's opening wrap to the
    // next segment's opening wrap. Requires a following segment to close it.
    const next = raw[i + 1];
    const lapTimeMs =
      isComplete && next !== undefined ? frames[next.startIndex]!.ts - frames[seg.startIndex]!.ts : null;
    let gap = false;
    for (let j = seg.startIndex + 1; j <= seg.endIndex; j++) {
      if (frames[j]!.ts - frames[j - 1]!.ts > GAP_MS) {
        gap = true;
        break;
      }
    }
    return { seg, tests, isComplete, lapTimeMs, crossesGap: gap };
  });

  const lapTimes = pass1.map((p) => p.lapTimeMs).filter((t): t is number => t !== null);
  const lapTimeMedianMs = lapTimes.length > 0 ? median(lapTimes) : NaN;
  const lapTimeMadMs = lapTimes.length > 0 ? mad(lapTimes) : NaN;

  const segments: Segment[] = pass1.map((p, i) => {
    const { seg, tests, isComplete, lapTimeMs, crossesGap } = p;
    const startPos = frames[seg.startIndex]!.pos;
    const endPos = frames[seg.endIndex]!.pos;
    const lapField = frames[seg.startIndex]!.lap;
    const notes: string[] = [];

    const suspect =
      isComplete &&
      lapTimeMs !== null &&
      lapTimeMadMs > 0 &&
      Math.abs(lapTimeMs - lapTimeMedianMs) > LAPTIME_SUSPECT_MAD * lapTimeMadMs;

    let kind: SegmentKind;
    if (isComplete) {
      kind = suspect ? "suspect-lap" : "racing-lap";
    } else if (tests.fullCoverage) {
      // reached both ends of the lap but failed continuity or pace -> not clean
      kind = "anomalous";
      if (!tests.continuity) notes.push("backward pos jump within lap (possible spin)");
      if (!tests.racingPace) notes.push("sustained sub-pace window within lap");
    } else if (startPos >= COVERAGE_EPS) {
      kind = "out-lap";
    } else {
      kind = "in-lap";
    }
    if (crossesGap) notes.push("recording gap falls within this segment");

    // Cross-check the recorder's lap field: it should increment by exactly 1
    // between consecutive segments. Report, do not trust.
    if (i > 0) {
      const prevLap = frames[pass1[i - 1]!.seg.startIndex]!.lap;
      if (lapField !== prevLap + 1) {
        notes.push(`lap field jumped ${prevLap}->${lapField} across this boundary`);
      }
    }

    return {
      index: i,
      startIndex: seg.startIndex,
      endIndex: seg.endIndex,
      startTs: frames[seg.startIndex]!.ts,
      endTs: frames[seg.endIndex]!.ts,
      startPos,
      endPos,
      frameCount: seg.endIndex - seg.startIndex + 1,
      lapField,
      tests,
      isComplete,
      kind,
      lapTimeMs,
      suspect,
      crossesGap,
      notes,
    };
  });

  const cleanLapIndices = segments.filter((s) => s.kind === "racing-lap").map((s) => s.index);

  return { segments, cleanLapIndices, lapTimeMedianMs, lapTimeMadMs };
}
