import { variance } from "./math.ts";
import type { Corner, CornerDetection } from "./corners.ts";
import type { ResampledLap, TrackModel } from "./track.ts";

/**
 * compareLaps — where did the worst lap lose time to the best lap, and why?
 *
 * Time is compared via cumulative-time-vs-position: each resampled lap already
 * carries per-bin cumulative time from its own s/f crossing, so the delta at a
 * bin is simply worst.t[bin] - best.t[bin]. Because that delta is cumulative,
 * its CHANGE across a span (corner or straight) is exactly the time gained or
 * lost in that span, and the spans tile the lap so the pieces sum to the total.
 */

// A lap is "braking" once brake exceeds this. 0.1 (brief-specified) is above
// sensor/pedal-rest noise but well below a real brake application.
export const BRAKE_ON_THRESHOLD = 0.1;

// How far before the apex we look for the brake-application point (~105 m). A
// braking zone starts within ~100 m of a corner; 25 bins covers the approach
// without reaching back into the previous corner (straights here are longer).
export const BRAKE_LOOKBACK_BINS = 25;

// Throttle level that counts as "back on power" for the reapplication point.
// Matches the corner-exit definition; throttle is effectively bimodal here.
export const THROTTLE_REAPPLIED = 0.8;

// The apex zone for "minimum speed" is the apex bin +/- this (~34 m), i.e. the
// slowest part of the corner, not the whole entry/exit span.
export const APEX_ZONE_BINS = 8;

export type Confidence = "high" | "low";

export interface DeltaAttribution {
  readonly id: string; // "T1".. for corners, "S0".. for straights
  readonly kind: "corner" | "straight";
  readonly entryPos: number;
  readonly exitPos: number;
  readonly entryM: number;
  readonly exitM: number;
  readonly deltaMs: number; // + = worst lost time here vs best
  readonly confidence: Confidence;
}

export interface CornerDiagnostic {
  readonly cornerId: string;
  readonly deltaMs: number; // time lost in this corner (worst vs best)
  readonly brakePointBestM: number | null;
  readonly brakePointWorstM: number | null;
  readonly brakePointDeltaM: number | null; // + = worst brakes later (deeper)
  readonly minApexSpeedBest: number;
  readonly minApexSpeedWorst: number;
  readonly apexSpeedDelta: number; // worst - best (km/h)
  readonly throttleReapplyBestM: number | null;
  readonly throttleReapplyWorstM: number | null;
  readonly throttleReapplyDeltaM: number | null; // + = worst gets back to power later
  readonly steeringVarianceBest: number;
  readonly steeringVarianceWorst: number;
  readonly tyreStateWorstC: { fl: number; fr: number; rl: number; rr: number };
  readonly confidence: Confidence;
}

export interface LapRef {
  readonly segmentIndex: number;
  readonly lapField: number;
  readonly lapTimeMs: number;
}

export interface LossAnalysis {
  readonly best: LapRef;
  readonly worst: LapRef;
  readonly totalDeltaMs: number;
  readonly attributions: readonly DeltaAttribution[];
  readonly cornerDiagnostics: readonly CornerDiagnostic[];
  readonly biggestLossCornerId: string | null;
}

function lapRef(l: ResampledLap): LapRef {
  return { segmentIndex: l.segmentIndex, lapField: l.lapField, lapTimeMs: l.lapTimeMs };
}

/** Cumulative delta D[bin] = worst - best (ms). */
function cumulativeDelta(best: ResampledLap, worst: ResampledLap): number[] {
  return worst.t.map((tw, i) => tw - best.t[i]!);
}

/** Tile the lap into corner spans and the straights between them. */
interface Span {
  id: string;
  kind: "corner" | "straight";
  startBin: number;
  endBin: number;
  corner?: Corner;
}
function tileSpans(corners: readonly Corner[], n: number): Span[] {
  const spans: Span[] = [];
  let pos = 0;
  let straightNo = 0;
  for (const c of corners) {
    if (c.entryBin > pos) {
      spans.push({ id: `S${straightNo++}`, kind: "straight", startBin: pos, endBin: c.entryBin - 1 });
    }
    spans.push({ id: c.id, kind: "corner", startBin: c.entryBin, endBin: c.exitBin, corner: c });
    pos = c.exitBin + 1;
  }
  if (pos < n) spans.push({ id: `S${straightNo}`, kind: "straight", startBin: pos, endBin: n - 1 });
  return spans;
}

function spanOverlapsGap(
  startPos: number,
  endPos: number,
  gapPositions: readonly number[],
  eitherLapHasGap: boolean,
): Confidence {
  if (!eitherLapHasGap) return "high";
  for (const gp of gapPositions) if (gp >= startPos && gp <= endPos) return "low";
  return "high";
}

/** First bin in [from, to] where brake exceeds threshold, else null. */
function firstBrakeBin(lap: ResampledLap, from: number, to: number): number | null {
  for (let i = Math.max(0, from); i <= to; i++) if (lap.brk[i]! > BRAKE_ON_THRESHOLD) return i;
  return null;
}

/** First bin at/after `from` where throttle is reapplied, else null. */
function throttleReapplyBin(lap: ResampledLap, from: number, to: number): number | null {
  for (let i = from; i <= to; i++) if (lap.thr[i]! >= THROTTLE_REAPPLIED) return i;
  return null;
}

function minSpeedAroundApex(lap: ResampledLap, apexBin: number, n: number): number {
  let m = Infinity;
  for (let i = Math.max(0, apexBin - APEX_ZONE_BINS); i <= Math.min(n - 1, apexBin + APEX_ZONE_BINS); i++) {
    if (lap.spd[i]! < m) m = lap.spd[i]!;
  }
  return m;
}

/** Variance of the lap's steering about the median line across the corner span. */
function steeringVarianceVsMedian(
  lap: ResampledLap,
  medianSteering: readonly number[],
  from: number,
  to: number,
): number {
  const residuals: number[] = [];
  for (let i = from; i <= to; i++) residuals.push(lap.absStr[i]! - medianSteering[i]!);
  return variance(residuals);
}

export function compareLaps(
  model: TrackModel,
  detection: CornerDetection,
  gapPositions: readonly number[],
): LossAnalysis {
  const { laps, posGrid, trackLength } = model;
  const n = posGrid.length;
  const toM = (bin: number) => posGrid[bin]! * trackLength;

  // best = fastest clean lap, worst = slowest clean lap
  const best = laps.reduce((a, b) => (a.lapTimeMs <= b.lapTimeMs ? a : b));
  const worst = laps.reduce((a, b) => (a.lapTimeMs >= b.lapTimeMs ? a : b));
  const D = cumulativeDelta(best, worst);
  const eitherHasGap = best.crossesGap || worst.crossesGap;

  const spans = tileSpans(detection.corners, n);
  const totalDeltaMs = worst.lapTimeMs - best.lapTimeMs;
  const lastSpanIdx = spans.length - 1;

  // Per-span delta: change in cumulative delta across the span. Using D at the
  // bin just before each span makes the pieces telescope to the total. The pos
  // grid stops at the last bin centre (~pos 0.9995), a sliver short of the s/f
  // line where lap time is actually measured; so the final span's endpoint uses
  // the true lap-time delta, absorbing that sliver and making the attribution
  // reconcile to the total exactly.
  const attributions: DeltaAttribution[] = spans.map((s, idx) => {
    const before = s.startBin > 0 ? D[s.startBin - 1]! : 0;
    const endCumulative = idx === lastSpanIdx ? totalDeltaMs : D[s.endBin]!;
    const deltaMs = endCumulative - before;
    const entryPos = posGrid[s.startBin]!;
    const exitPos = posGrid[s.endBin]!;
    return {
      id: s.id,
      kind: s.kind,
      entryPos,
      exitPos,
      entryM: toM(s.startBin),
      exitM: toM(s.endBin),
      deltaMs,
      confidence: spanOverlapsGap(entryPos, exitPos, gapPositions, eitherHasGap),
    };
  });

  // Per-corner diagnostics of the worst lap vs the best lap.
  const cornerDiagnostics: CornerDiagnostic[] = detection.corners.map((c) => {
    const before = c.entryBin > 0 ? D[c.entryBin - 1]! : 0;
    const deltaMs = D[c.exitBin]! - before;
    const brakeFrom = c.entryBin - BRAKE_LOOKBACK_BINS;
    const bBest = firstBrakeBin(best, brakeFrom, c.apexBin);
    const bWorst = firstBrakeBin(worst, brakeFrom, c.apexBin);
    const trBest = throttleReapplyBin(best, c.apexBin, c.exitBin);
    const trWorst = throttleReapplyBin(worst, c.apexBin, c.exitBin);
    const apexTyre = {
      fl: worst.tyreFL[c.apexBin]!,
      fr: worst.tyreFR[c.apexBin]!,
      rl: worst.tyreRL[c.apexBin]!,
      rr: worst.tyreRR[c.apexBin]!,
    };
    const minBest = minSpeedAroundApex(best, c.apexBin, n);
    const minWorst = minSpeedAroundApex(worst, c.apexBin, n);
    return {
      cornerId: c.id,
      deltaMs,
      brakePointBestM: bBest === null ? null : toM(bBest),
      brakePointWorstM: bWorst === null ? null : toM(bWorst),
      brakePointDeltaM: bBest === null || bWorst === null ? null : toM(bWorst) - toM(bBest),
      minApexSpeedBest: minBest,
      minApexSpeedWorst: minWorst,
      apexSpeedDelta: minWorst - minBest,
      throttleReapplyBestM: trBest === null ? null : toM(trBest),
      throttleReapplyWorstM: trWorst === null ? null : toM(trWorst),
      throttleReapplyDeltaM: trBest === null || trWorst === null ? null : toM(trWorst) - toM(trBest),
      steeringVarianceBest: steeringVarianceVsMedian(best, detection.medianSteering, c.entryBin, c.exitBin),
      steeringVarianceWorst: steeringVarianceVsMedian(worst, detection.medianSteering, c.entryBin, c.exitBin),
      tyreStateWorstC: apexTyre,
      confidence: spanOverlapsGap(c.entryPos, c.exitPos, gapPositions, eitherHasGap),
    };
  });

  // The corner where the worst lap lost the most time — the radio's focus.
  let biggestLossCornerId: string | null = null;
  let maxLoss = -Infinity;
  for (const d of cornerDiagnostics) {
    if (d.deltaMs > maxLoss) {
      maxLoss = d.deltaMs;
      biggestLossCornerId = d.cornerId;
    }
  }

  return {
    best: lapRef(best),
    worst: lapRef(worst),
    totalDeltaMs,
    attributions,
    cornerDiagnostics,
    biggestLossCornerId,
  };
}
