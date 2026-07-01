import { mean, variance } from "./math.ts";
import type { Corner, CornerDetection } from "./corners.ts";
import type { ResampledLap, TrackModel } from "./track.ts";

/**
 * compareLaps — where did the worst lap lose time to the best lap, and why?
 *
 * Time is compared via cumulative-time-vs-position. Detection can legally emit a
 * corner that straddles the start/finish line (entryBin > exitBin), so we do all
 * tiling and attribution in the SAME rotated frame corner detection uses (index
 * 0 on a straight — see CornerDetection.rotation), where every corner is a
 * contiguous [entry..exit] run, then map bins/positions back mod N for reporting.
 *
 * Why the cumulative delta must be re-based to the rotation anchor, not merely
 * re-indexed: each lap's resampled `t` is cumulative time from its OWN s/f
 * crossing, so D = worst.t - best.t is a well-defined function of track position,
 * but it has a step at the s/f line (just after s/f D ~ 0, just before it D ~
 * total). If we tiled the rotated frame using D simply re-indexed, the one span
 * that contains the s/f line would straddle that step and report garbage. So we
 * re-express each lap's time as "time since passing the anchor" (a clean 0..
 * lapTime ramp with the step moved onto the anchor straight = rotated index 0,
 * which is a tiling boundary). For any span NOT containing the s/f line this is
 * identical to the original-frame delta; only the s/f-straight differs, and now
 * correctly. The pieces still telescope to the total lap-time delta.
 */

// A lap is "braking" once brake exceeds this. 0.1 (brief-specified) is above
// sensor/pedal-rest noise but well below a real brake application.
export const BRAKE_ON_THRESHOLD = 0.1;

// Throttle level that counts as "back on power" for the reapplication point.
// Matches the corner-exit definition; throttle is effectively bimodal here.
export const THROTTLE_REAPPLIED = 0.8;

// The apex zone for "minimum speed" is the apex bin +/- this (~34 m), i.e. the
// slowest part of the corner, not the whole entry/exit span.
export const APEX_ZONE_BINS = 8;

export type Confidence = "high" | "low";

/** A recording gap belonging to a specific lap, as a position interval. */
export interface LapGap {
  readonly segmentIndex: number; // which lap (segment) the gap occurred in
  readonly startPos: number;
  readonly endPos: number;
}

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
  readonly brakeAppliedBest: boolean; // did the best lap brake into this corner at all?
  readonly brakeAppliedWorst: boolean;
  readonly brakePointBestM: number | null;
  readonly brakePointWorstM: number | null;
  readonly brakePointDeltaM: number | null; // + = worst brakes later (deeper); null if either didn't brake
  readonly minApexSpeedBest: number;
  readonly minApexSpeedWorst: number;
  readonly apexSpeedDelta: number; // worst - best (km/h)
  readonly throttleReapplyBestM: number | null;
  readonly throttleReapplyWorstM: number | null;
  readonly throttleReapplyDeltaM: number | null; // + = worst gets back to power later
  // Steering vs the median line across the corner: variance is WOBBLE (spread
  // about the lap's own mean residual); meanOffset is LINE CHOICE (a
  // consistently wider/tighter line shows here, not in the variance).
  readonly steeringWobbleBest: number;
  readonly steeringWobbleWorst: number;
  readonly steeringLineOffsetBest: number;
  readonly steeringLineOffsetWorst: number;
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

/** Rotate so out[i] = arr[(i + rot) mod N]. */
function rotate(arr: readonly number[], rot: number): number[] {
  const n = arr.length;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = arr[(i + rot) % n]!;
  return out;
}

/**
 * "Time since passing the rotation anchor", a clean 0..lapTime ramp: at the
 * anchor it is 0; going forward it increases, wrapping across the s/f line.
 * Indexed by ROTATED bin.
 */
function timeSinceAnchor(t: readonly number[], lapTimeMs: number, rot: number): number[] {
  const n = t.length;
  const tAnchor = t[rot]!;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const o = (i + rot) % n;
    out[i] = (((t[o]! - tAnchor) % lapTimeMs) + lapTimeMs) % lapTimeMs;
  }
  return out;
}

/**
 * Brake application point by BACKWARD walk from the apex: find the latest braking
 * at/before the apex, then walk back through its contiguous run to the start.
 * Bounded by the previous corner's exit so it can't reach into an earlier corner.
 * Returns whether the lap braked at all in that window, and the application bin.
 */
function brakePoint(
  brk: readonly number[],
  apex: number,
  lowerBound: number,
): { applied: boolean; bin: number | null } {
  let k = apex;
  while (k > lowerBound && !(brk[k]! > BRAKE_ON_THRESHOLD)) k--;
  if (!(brk[k]! > BRAKE_ON_THRESHOLD)) return { applied: false, bin: null };
  while (k > lowerBound && brk[k - 1]! > BRAKE_ON_THRESHOLD) k--;
  return { applied: true, bin: k };
}

/** First bin in [from, to] where throttle is reapplied, else null. */
function throttleReapplyBin(thr: readonly number[], from: number, to: number): number | null {
  for (let i = from; i <= to; i++) if (thr[i]! >= THROTTLE_REAPPLIED) return i;
  return null;
}

function minSpeedAroundApex(spd: readonly number[], apex: number, n: number): number {
  let m = Infinity;
  for (let i = Math.max(0, apex - APEX_ZONE_BINS); i <= Math.min(n - 1, apex + APEX_ZONE_BINS); i++) {
    if (spd[i]! < m) m = spd[i]!;
  }
  return m;
}

/** Residuals of a lap's steering about the median line over [from, to]. */
function steeringResiduals(
  absStr: readonly number[],
  medianSteering: readonly number[],
  from: number,
  to: number,
): number[] {
  const r: number[] = [];
  for (let i = from; i <= to; i++) r.push(absStr[i]! - medianSteering[i]!);
  return r;
}

export function compareLaps(
  model: TrackModel,
  detection: CornerDetection,
  gaps: readonly LapGap[],
): LossAnalysis {
  const { laps, posGrid, trackLength } = model;
  const n = posGrid.length;
  const rot = detection.rotation;
  const toOrigBin = (rotBin: number) => (rotBin + rot) % n;
  const toRotBin = (origBin: number) => (((origBin - rot) % n) + n) % n;
  const toM = (rotBin: number) => posGrid[toOrigBin(rotBin)]! * trackLength;
  const toPos = (rotBin: number) => posGrid[toOrigBin(rotBin)]!;

  // best = fastest clean lap, worst = slowest clean lap. With a single clean lap
  // best === worst, totalDelta = 0 and every delta is 0 — a valid, if trivial,
  // result (guarded only in that biggestLossCornerId stays null when nothing was lost).
  const best = laps.reduce((a, b) => (a.lapTimeMs <= b.lapTimeMs ? a : b));
  const worst = laps.reduce((a, b) => (a.lapTimeMs >= b.lapTimeMs ? a : b));
  const totalDeltaMs = worst.lapTimeMs - best.lapTimeMs;

  // Everything below is in the rotated frame (index 0 on a straight).
  const Drot = (() => {
    const bTSA = timeSinceAnchor(best.t, best.lapTimeMs, rot);
    const wTSA = timeSinceAnchor(worst.t, worst.lapTimeMs, rot);
    return wTSA.map((tw, i) => tw - bTSA[i]!);
  })();
  const bestBrk = rotate(best.brk, rot);
  const worstBrk = rotate(worst.brk, rot);
  const bestThr = rotate(best.thr, rot);
  const worstThr = rotate(worst.thr, rot);
  const bestSpd = rotate(best.spd, rot);
  const worstSpd = rotate(worst.spd, rot);
  const bestStr = rotate(best.absStr, rot);
  const worstStr = rotate(worst.absStr, rot);
  const medStr = rotate(detection.medianSteering, rot);
  const wTyreFL = rotate(worst.tyreFL, rot);
  const wTyreFR = rotate(worst.tyreFR, rot);
  const wTyreRL = rotate(worst.tyreRL, rot);
  const wTyreRR = rotate(worst.tyreRR, rot);

  // Corners in the rotated frame, contiguous and ordered by position.
  interface RotCorner {
    corner: Corner;
    entry: number;
    apex: number;
    exit: number;
  }
  const rotCorners: RotCorner[] = detection.corners
    .map((c) => ({ corner: c, entry: toRotBin(c.entryBin), apex: toRotBin(c.apexBin), exit: toRotBin(c.exitBin) }))
    .sort((a, b) => a.entry - b.entry);

  // Only gaps belonging to the best or worst lap can lower confidence, and a gap
  // is an INTERVAL: overlap, not point containment. Convert each relevant gap to
  // a rotated bin interval (gaps never straddle the anchor straight).
  const relevantGaps = gaps
    .filter((g) => g.segmentIndex === best.segmentIndex || g.segmentIndex === worst.segmentIndex)
    .map((g) => {
      const a = toRotBin(Math.round(g.startPos * n));
      const b = toRotBin(Math.round(g.endPos * n));
      return { lo: Math.min(a, b), hi: Math.max(a, b) };
    });
  const confidenceFor = (startBin: number, endBin: number): Confidence =>
    relevantGaps.some((g) => g.lo <= endBin && startBin <= g.hi) ? "low" : "high";

  // Tile [0, N) into corner spans and the straights between them (rotated frame).
  interface Span {
    id: string;
    kind: "corner" | "straight";
    start: number;
    end: number;
  }
  const spans: Span[] = [];
  let cursor = 0;
  let straightNo = 0;
  for (const rc of rotCorners) {
    if (rc.entry > cursor) spans.push({ id: `S${straightNo++}`, kind: "straight", start: cursor, end: rc.entry - 1 });
    spans.push({ id: rc.corner.id, kind: "corner", start: rc.entry, end: rc.exit });
    cursor = rc.exit + 1;
  }
  if (cursor < n) spans.push({ id: `S${straightNo}`, kind: "straight", start: cursor, end: n - 1 });

  // Per-span delta telescopes to the total; the final span absorbs the sliver
  // between the last bin and the anchor (both on the same straight).
  const lastIdx = spans.length - 1;
  const attributions: DeltaAttribution[] = spans.map((s, idx) => {
    const before = s.start > 0 ? Drot[s.start - 1]! : 0;
    const endCumulative = idx === lastIdx ? totalDeltaMs : Drot[s.end]!;
    return {
      id: s.id,
      kind: s.kind,
      entryPos: toPos(s.start),
      exitPos: toPos(s.end),
      entryM: toM(s.start),
      exitM: toM(s.end),
      deltaMs: endCumulative - before,
      confidence: confidenceFor(s.start, s.end),
    };
  });

  // Per-corner diagnostics of the worst lap vs the best lap (rotated frame).
  const cornerDiagnostics: CornerDiagnostic[] = rotCorners.map((rc, i) => {
    const { entry, apex, exit } = rc;
    const prevExit = i > 0 ? rotCorners[i - 1]!.exit : -1;
    const before = entry > 0 ? Drot[entry - 1]! : 0;

    const bBest = brakePoint(bestBrk, apex, prevExit);
    const bWorst = brakePoint(worstBrk, apex, prevExit);
    const trBest = throttleReapplyBin(bestThr, apex, exit);
    const trWorst = throttleReapplyBin(worstThr, apex, exit);
    const resBest = steeringResiduals(bestStr, medStr, entry, exit);
    const resWorst = steeringResiduals(worstStr, medStr, entry, exit);

    return {
      cornerId: rc.corner.id,
      deltaMs: Drot[exit]! - before,
      brakeAppliedBest: bBest.applied,
      brakeAppliedWorst: bWorst.applied,
      brakePointBestM: bBest.bin === null ? null : toM(bBest.bin),
      brakePointWorstM: bWorst.bin === null ? null : toM(bWorst.bin),
      brakePointDeltaM: bBest.bin === null || bWorst.bin === null ? null : toM(bWorst.bin) - toM(bBest.bin),
      minApexSpeedBest: minSpeedAroundApex(bestSpd, apex, n),
      minApexSpeedWorst: minSpeedAroundApex(worstSpd, apex, n),
      apexSpeedDelta: minSpeedAroundApex(worstSpd, apex, n) - minSpeedAroundApex(bestSpd, apex, n),
      throttleReapplyBestM: trBest === null ? null : toM(trBest),
      throttleReapplyWorstM: trWorst === null ? null : toM(trWorst),
      throttleReapplyDeltaM: trBest === null || trWorst === null ? null : toM(trWorst) - toM(trBest),
      steeringWobbleBest: variance(resBest),
      steeringWobbleWorst: variance(resWorst),
      steeringLineOffsetBest: mean(resBest),
      steeringLineOffsetWorst: mean(resWorst),
      tyreStateWorstC: { fl: wTyreFL[apex]!, fr: wTyreFR[apex]!, rl: wTyreRL[apex]!, rr: wTyreRR[apex]! },
      confidence: confidenceFor(entry, exit),
    };
  });

  // The corner where the worst lap lost the most time — the radio's focus. Null
  // if nothing was lost anywhere (e.g. a single clean lap: total 0).
  let biggestLossCornerId: string | null = null;
  let maxLoss = 0;
  for (const d of cornerDiagnostics) {
    if (d.deltaMs > maxLoss) {
      maxLoss = d.deltaMs;
      biggestLossCornerId = d.cornerId;
    }
  }

  // Reporting order (pure display; deltas already computed, so order-independent).
  // Diagnostics in track order T1..Tn; attributions as a lap read from the s/f
  // line (they are computed as a cycle starting at the anchor straight), with
  // straights relabelled S0.. in that display order.
  const orderedDiagnostics = [...cornerDiagnostics].sort(
    (a, b) => Number(a.cornerId.slice(1)) - Number(b.cornerId.slice(1)),
  );
  const sfBin = (n - rot) % n; // rotated bin of the s/f line (original pos 0)
  let startIdx = spans.findIndex((s) => s.start <= sfBin && sfBin <= s.end);
  if (startIdx < 0) startIdx = 0;
  const rotatedToSf = [...attributions.slice(startIdx), ...attributions.slice(0, startIdx)];
  // Coalesce consecutive straights: the anchor splits one straight into the first
  // and last spans of the rotated cycle, which land adjacent after the s/f
  // rotation. Merge them so each corner pair has exactly one straight between it.
  const coalesced: DeltaAttribution[] = [];
  for (const a of rotatedToSf) {
    const prev = coalesced[coalesced.length - 1];
    if (a.kind === "straight" && prev && prev.kind === "straight") {
      coalesced[coalesced.length - 1] = {
        ...prev,
        exitPos: a.exitPos,
        exitM: a.exitM,
        deltaMs: prev.deltaMs + a.deltaMs,
        confidence: prev.confidence === "low" || a.confidence === "low" ? "low" : "high",
      };
    } else {
      coalesced.push(a);
    }
  }
  let sNo = 0;
  const orderedAttributions = coalesced.map((a) => (a.kind === "straight" ? { ...a, id: `S${sNo++}` } : a));

  return {
    best: lapRef(best),
    worst: lapRef(worst),
    totalDeltaMs,
    attributions: orderedAttributions,
    cornerDiagnostics: orderedDiagnostics,
    biggestLossCornerId,
  };
}
