import type { Channel, Frame } from "./types.ts";
import { lerpAt, mad, meanAbsDev, median } from "./math.ts";

/**
 * repair() — turn a decoded-but-untrusted frame list into a repaired list plus a
 * ledger of exactly what was changed and why. Two independent detectors run:
 *
 *   1. Per-channel Hampel filter (robust single-frame outlier detection).
 *   2. A cross-channel physics check: measured `spd` vs the speed implied by
 *      d(pos)/dt x trackLength. When the two disagree wildly AND `spd` (not
 *      `pos`) is the locally discontinuous channel, `spd` is the corrupt one.
 *
 * Both must be GENERIC — no rule references a specific lap/pos/frame. The known
 * spike (4021 km/h) and back-jump (pos dip) fall out of these detectors, not out
 * of special cases. Nothing is ever interpolated across a recording gap > 1 s;
 * such gaps are reported as no-data intervals and their boundary frames are left
 * untouched.
 */

// --- Constants (all derived from this stint's measured distributions) --------

// Window half-width. 2*R+1 = 7 frames ~= 0.4 s at the 55 ms median cadence.
// Long enough that a single outlier cannot move the window median (7 samples,
// median survives 1 bad point); short enough that the car's state (straight vs
// corner) barely changes across it. R=1 (window 3) would let one outlier be a
// third of the window; R>5 starts blending distinct corners together.
export const HAMPEL_RADIUS = 3;

// Outlier threshold in MADs. Measured separation on this stint: normal
// frame-to-frame variation stays under ~3 MAD, the pos back-jump sits at 8.5 MAD
// and the speed spike at ~12700 MAD. k=5 lands in the empty gap between the two
// populations. Raising k past 8.5 would miss the back-jump; lowering toward 3
// risks clipping legitimate sharp-but-real transitions (they are protected
// anyway by the return-to-trend guard below).
export const HAMPEL_K = 5;

// Materiality gate. A pure k*MAD test has no sense of magnitude: on an
// ultra-smooth channel (rpm barely moves between shifts, MAD ~ 10 rpm) it flags
// sub-percent sensor noise as "outliers". So we additionally require the
// excursion to exceed M times the channel's normal per-frame change
// (median |delta| over non-gap frames). Measured on this stint the two
// populations are cleanly separated: genuine corruptions sit at 28.6x (pos
// back-jump), 1138x (a garbage 64510 rpm reading) and 6276x (the speed spike)
// the typical step, while minor rpm noise sits at ~1.1x. M=10 lands in the wide
// empty gap. Above ~28 it would start missing the pos back-jump; below ~2 it
// would re-admit rpm noise.
export const MATERIALITY_M = 10;

// A frame interval longer than this is a recording gap, not a sample. Median
// cadence is 55 ms and the worst legitimate jitter is ~0.5 s; the one real gap
// in this stint is 2.67 s. 1000 ms sits well above jitter and below the gap, so
// its exact value is not sensitive. Across such a boundary we never interpolate.
export const GAP_MS = 1000;

// Channels the Hampel filter runs on: continuous physical-state signals where a
// robust median/MAD is meaningful. `thr`/`brk` are bounded control inputs that
// legitimately step between 0 and 1 within one frame (Hampel would erase real
// driver actions), and `gear` is discrete/ordinal — so they are excluded.
export const REPAIR_CHANNELS: readonly Channel[] = ["pos", "spd", "str", "rpm"];

// Speed cross-check: implied track length is computed only over "sane" frames.
// dpos below 1e-4 means an essentially stopped car (spd/dpos is numerically
// unstable); dpos above 0.01 means a wrap (~ -1 after unwrap handling) or a gap
// (~0.045 here). The body of the dpos distribution is [1e-4, 0.0014] (p01..p99),
// so both bounds sit outside the real data with margin.
export const SANE_DPOS_MIN = 1e-4;
export const SANE_DPOS_MAX = 0.01;

// Relative speed disagreement that counts as "wild". Normal (spd - implied)/implied
// stays within [-0.18, +0.26] (p01..p99) on this stint; the spike is +14.7. 1.0
// (spd more than double what position implies) sits in the wide empty gap. Moving
// it down toward 0.3 would start flagging honest sensor/quantization scatter.
export const SPD_CROSS_FACTOR = 1.0;

// --- Result shapes -----------------------------------------------------------

/** A recording gap: no data exists between two frames. Never interpolated over. */
export interface Gap {
  readonly beforeIndex: number; // index of the last frame before the gap
  readonly afterIndex: number; // index of the first frame after the gap
  readonly fromTs: number;
  readonly toTs: number;
  readonly durationMs: number;
  readonly atPos: number; // pos where the recording dropped out
}

/** One repaired frame-channel, with the raw value and which detector(s) fired. */
export interface Repair {
  readonly index: number;
  readonly ts: number;
  readonly lap: number;
  readonly pos: number;
  readonly channel: Channel;
  readonly rawValue: number;
  readonly repairedValue: number;
  readonly detectors: readonly string[];
  readonly reason: string;
}

export interface RepairResult {
  readonly frames: readonly Frame[];
  readonly repairs: readonly Repair[];
  readonly gaps: readonly Gap[];
  /** Robust track-length estimate used internally for the speed cross-check (m). */
  readonly provisionalTrackLength: number;
}

// --- Runs (contiguous stretches with no gap) ---------------------------------

interface Run {
  readonly start: number; // inclusive
  readonly end: number; // inclusive
}

function findRunsAndGaps(frames: readonly Frame[]): { runs: Run[]; gaps: Gap[] } {
  const runs: Run[] = [];
  const gaps: Gap[] = [];
  if (frames.length === 0) return { runs, gaps };

  let runStart = 0;
  for (let i = 1; i < frames.length; i++) {
    const dt = frames[i]!.ts - frames[i - 1]!.ts;
    if (dt > GAP_MS) {
      runs.push({ start: runStart, end: i - 1 });
      gaps.push({
        beforeIndex: i - 1,
        afterIndex: i,
        fromTs: frames[i - 1]!.ts,
        toTs: frames[i]!.ts,
        durationMs: dt,
        atPos: frames[i - 1]!.pos,
      });
      runStart = i;
    }
  }
  runs.push({ start: runStart, end: frames.length - 1 });
  return { runs, gaps };
}

// --- pos unwrapping ----------------------------------------------------------

/**
 * Unwrap `pos` into a monotonically increasing series by adding 1 at every
 * start/finish crossing (dp < -0.5). Hampel needs a locally smooth signal; the
 * raw pos has a 0.999 -> 0.0 cliff at each lap that would wreck a windowed
 * median. On the unwrapped series a genuine back-jump is still a clean dip.
 */
function unwrapPos(frames: readonly Frame[]): number[] {
  const out: number[] = [];
  let offset = 0;
  for (let i = 0; i < frames.length; i++) {
    if (i > 0) {
      const dp = frames[i]!.pos - frames[i - 1]!.pos;
      if (dp < -0.5) offset += 1;
    }
    out.push(frames[i]!.pos + offset);
  }
  return out;
}

// --- Generic Hampel detection ------------------------------------------------

interface HampelHit {
  readonly index: number;
  readonly repaired: number; // proposed replacement (neighbor interpolation)
}

/** Median of |series[i] - series[i-1]| within runs: the channel's normal step. */
function typicalStep(series: readonly number[], runs: readonly Run[]): number {
  const steps: number[] = [];
  for (const run of runs) {
    for (let i = run.start + 1; i <= run.end; i++) steps.push(Math.abs(series[i]! - series[i - 1]!));
  }
  return steps.length === 0 ? 0 : median(steps);
}

/**
 * Run the Hampel test on one numeric series, respecting run boundaries. A point
 * is flagged only if it is an ISOLATED single-frame excursion that is BOTH:
 *   - statistically anomalous: |x - med| > k*MAD, and
 *   - materially large: |x - med| > minExcursion (M x the normal per-frame step),
 * while both neighbors sit within k*MAD of the window median (the "returns to
 * trend" guard). The return-to-trend guard protects real fast transitions (hard
 * braking / turn-in persist for several frames); the materiality gate protects
 * ultra-smooth channels from having sub-percent sensor noise "repaired".
 */
function hampelDetect(
  series: readonly number[],
  ts: readonly number[],
  runs: readonly Run[],
  r: number,
  k: number,
  minExcursion: number,
): HampelHit[] {
  const hits: HampelHit[] = [];
  for (const run of runs) {
    for (let i = run.start + r; i <= run.end - r; i++) {
      const window: number[] = [];
      for (let j = i - r; j <= i + r; j++) window.push(series[j]!);
      const med = median(window);
      // MAD is the primary robust scale. It implodes to 0 when >half the window
      // is identical (even with a gross outlier present), so fall back to a
      // mean-absolute-deviation scale in that case. If BOTH are zero the window
      // is perfectly constant and there is genuinely nothing to flag.
      let scale = mad(window, med);
      if (scale <= 0) scale = meanAbsDev(window, med);
      if (scale <= 0) continue;
      const thresh = k * scale;
      const dev = Math.abs(series[i]! - med);
      if (dev <= thresh) continue;
      if (dev <= minExcursion) continue; // statistically odd but physically negligible
      const prevDev = Math.abs(series[i - 1]! - med);
      const nextDev = Math.abs(series[i + 1]! - med);
      if (prevDev > thresh || nextDev > thresh) continue; // not an isolated blip
      const repaired = lerpAt([ts[i - 1]!, ts[i + 1]!], [series[i - 1]!, series[i + 1]!], ts[i]!);
      hits.push({ index: i, repaired });
    }
  }
  return hits;
}

// --- Provisional track length ------------------------------------------------

function impliedTrackLength(frames: readonly Frame[], runs: readonly Run[]): number {
  const samples: number[] = [];
  for (const run of runs) {
    for (let i = run.start + 1; i <= run.end; i++) {
      const dtS = (frames[i]!.ts - frames[i - 1]!.ts) / 1000;
      const dpos = frames[i]!.pos - frames[i - 1]!.pos;
      if (dtS <= 0) continue;
      if (dpos < SANE_DPOS_MIN || dpos > SANE_DPOS_MAX) continue;
      samples.push((frames[i]!.spd / 3.6) * (dtS / dpos));
    }
  }
  return median(samples);
}

// --- Cross-channel speed check ----------------------------------------------

/**
 * For each interior frame, compare measured spd to the speed implied by
 * position: v_implied = (dpos * L / dt). Flag spd when the disagreement is wild
 * AND spd is the locally-discontinuous channel (its Hampel test fires) while pos
 * is not (pos's does not). That attribution is what stops us from blaming spd at
 * a pos back-jump, where the physics also "disagrees" but pos is the culprit.
 */
function speedCrossCheck(
  frames: readonly Frame[],
  runs: readonly Run[],
  trackLength: number,
  spdHampel: ReadonlySet<number>,
  posHampel: ReadonlySet<number>,
): HampelHit[] {
  const hits: HampelHit[] = [];
  for (const run of runs) {
    for (let i = run.start + 1; i < run.end; i++) {
      const dtS = (frames[i]!.ts - frames[i - 1]!.ts) / 1000;
      const dpos = frames[i]!.pos - frames[i - 1]!.pos;
      if (dtS <= 0 || dpos < SANE_DPOS_MIN || dpos > SANE_DPOS_MAX) continue;
      const implied = (dpos * trackLength) / dtS; // m/s
      const impliedKmh = implied * 3.6;
      const rel = (frames[i]!.spd - impliedKmh) / Math.max(impliedKmh, 10);
      if (Math.abs(rel) <= SPD_CROSS_FACTOR) continue;
      // Attribute to spd only if spd is the discontinuous one, not pos.
      if (!spdHampel.has(i) || posHampel.has(i)) continue;
      const repaired = lerpAt(
        [frames[i - 1]!.ts, frames[i + 1]!.ts],
        [frames[i - 1]!.spd, frames[i + 1]!.spd],
        frames[i]!.ts,
      );
      hits.push({ index: i, repaired });
    }
  }
  return hits;
}

// --- Assembly ----------------------------------------------------------------

function channelValue(frame: Frame, channel: Channel): number {
  return frame[channel];
}

function withChannel(frame: Frame, channel: Channel, value: number): Frame {
  return { ...frame, [channel]: value };
}

export function repair(input: readonly Frame[]): RepairResult {
  const { runs, gaps } = findRunsAndGaps(input);
  const ts = input.map((f) => f.ts);

  // Per-channel Hampel. `pos` is detected on its unwrapped series, then the
  // repaired value is re-wrapped back into [0,1).
  const hitsByChannel = new Map<Channel, HampelHit[]>();
  const posUnwrapped = unwrapPos(input);
  for (const channel of REPAIR_CHANNELS) {
    const series = channel === "pos" ? posUnwrapped : input.map((f) => channelValue(f, channel));
    const minExcursion = MATERIALITY_M * typicalStep(series, runs);
    const hits = hampelDetect(series, ts, runs, HAMPEL_RADIUS, HAMPEL_K, minExcursion);
    if (channel === "pos") {
      // Re-wrap: the unwrapped repaired value minus its integer lap offset.
      const rewrapped = hits.map((h) => ({
        index: h.index,
        repaired: h.repaired - Math.floor(posUnwrapped[h.index]!),
      }));
      hitsByChannel.set(channel, rewrapped);
    } else {
      hitsByChannel.set(channel, hits);
    }
  }

  // Cross-check needs the Hampel verdicts to attribute the culprit channel.
  const provisionalTrackLength = impliedTrackLength(input, runs);
  const spdSet = new Set((hitsByChannel.get("spd") ?? []).map((h) => h.index));
  const posSet = new Set((hitsByChannel.get("pos") ?? []).map((h) => h.index));
  const crossHits = speedCrossCheck(input, runs, provisionalTrackLength, spdSet, posSet);

  // Collect repairs. Key by index+channel; merge detector tags so a frame caught
  // by both Hampel and the cross-check is reported once with both citations.
  interface Pending {
    channel: Channel;
    repaired: number;
    detectors: Set<string>;
  }
  const pending = new Map<string, Pending>();
  const keyOf = (index: number, channel: Channel) => `${index}:${channel}`;

  for (const [channel, hits] of hitsByChannel) {
    for (const h of hits) {
      pending.set(keyOf(h.index, channel), {
        channel,
        repaired: h.repaired,
        detectors: new Set(["hampel"]),
      });
    }
  }
  for (const h of crossHits) {
    const key = keyOf(h.index, "spd");
    const existing = pending.get(key);
    if (existing) existing.detectors.add("spd-vs-position");
    else
      pending.set(key, { channel: "spd", repaired: h.repaired, detectors: new Set(["spd-vs-position"]) });
  }

  // Apply repairs and build the ledger, ordered by frame index then channel.
  const frames: Frame[] = input.map((f) => ({ ...f, tyres: { ...f.tyres } }));
  const repairs: Repair[] = [];
  const entries = [...pending.entries()].sort((a, b) => {
    const ia = Number(a[0].split(":")[0]);
    const ib = Number(b[0].split(":")[0]);
    return ia - ib;
  });
  for (const [key, p] of entries) {
    const index = Number(key.split(":")[0]);
    const original = input[index]!;
    const rawValue = channelValue(original, p.channel);
    frames[index] = withChannel(frames[index]!, p.channel, p.repaired);
    const detectors = [...p.detectors];
    repairs.push({
      index,
      ts: original.ts,
      lap: original.lap,
      pos: original.pos,
      channel: p.channel,
      rawValue,
      repairedValue: p.repaired,
      detectors,
      reason: reasonFor(p.channel, rawValue, p.repaired, detectors),
    });
  }

  return { frames, repairs, gaps, provisionalTrackLength };
}

function reasonFor(
  channel: Channel,
  rawValue: number,
  repaired: number,
  detectors: readonly string[],
): string {
  const src = detectors.includes("spd-vs-position")
    ? "isolated single-frame outlier, corroborated by spd-vs-position physics"
    : "isolated single-frame outlier (Hampel)";
  return `${channel} ${rawValue} -> ${round(repaired)} (${src})`;
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}
