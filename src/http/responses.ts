import type { StintAnalysis } from "../pipeline.ts";
import { median, quantile } from "../math.ts";

/**
 * Wire-shape builders: map the internal StintAnalysis into the compact JSON each
 * endpoint returns. The resampled per-bin arrays (1000 values per lap per
 * channel) never leave the process — endpoints report derived scalars only.
 * Rounding here is for human readability of the API; lap times stay in whole ms.
 */

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const rM = (x: number) => Math.round(x); // metres
const rMOrNull = (x: number | null) => (x === null ? null : Math.round(x));

export function summaryResponse(a: StintAnalysis) {
  const frames = a.decoded.frames;
  const intervals: number[] = [];
  for (let i = 1; i < frames.length; i++) intervals.push(frames[i]!.ts - frames[i - 1]!.ts);
  const durationMs = frames.length > 0 ? frames[frames.length - 1]!.ts - frames[0]!.ts : 0;

  return {
    recorder: a.raw.recorder,
    session_id: a.raw.session_id,
    schema: a.raw.schema,
    note: a.raw.note,
    frames: {
      count: frames.length,
      droppedDuplicates: a.decoded.droppedDuplicates,
      reordered: a.decoded.reordered,
      durationSeconds: r3(durationMs / 1000),
      medianIntervalMs: intervals.length ? median(intervals) : 0,
      minIntervalMs: intervals.length ? Math.min(...intervals) : 0,
      maxIntervalMs: intervals.length ? Math.max(...intervals) : 0,
      p99IntervalMs: intervals.length ? r1(quantile(intervals, 0.99)) : 0,
    },
    tyreTemperatureNote:
      "Tyre temperatures are decoded from fixed-point deci-degrees (raw/10) at ingestion; all values reported in Celsius.",
    gaps: a.repaired.gaps.map((g) => ({
      beforeIndex: g.beforeIndex,
      afterIndex: g.afterIndex,
      durationSeconds: r3(g.durationMs / 1000),
      atPos: r3(g.atPos),
      fromTs: g.fromTs,
      toTs: g.toTs,
    })),
    repairs: a.repaired.repairs.map((rep) => ({
      index: rep.index,
      ts: rep.ts,
      lap: rep.lap,
      pos: r3(rep.pos),
      channel: rep.channel,
      rawValue: rep.rawValue,
      repairedValue: r3(rep.repairedValue),
      detectors: rep.detectors,
      reason: rep.reason,
    })),
    trackLengthM: rM(a.track.trackLength),
    laps: {
      segmentsTotal: a.segmentation.segments.length,
      cleanRacingLaps: a.segmentation.cleanLapIndices.length,
      cleanLapFields: a.segmentation.cleanLapIndices.map((i) => a.segmentation.segments[i]!.lapField),
    },
  };
}

export function lapsResponse(a: StintAnalysis) {
  return {
    lapTimeMedianSeconds: r3(a.segmentation.lapTimeMedianMs / 1000),
    lapTimeMadSeconds: r3(a.segmentation.lapTimeMadMs / 1000),
    cleanLapIndices: a.segmentation.cleanLapIndices,
    segments: a.segmentation.segments.map((s) => ({
      index: s.index,
      kind: s.kind,
      lapField: s.lapField,
      frameCount: s.frameCount,
      startPos: r3(s.startPos),
      endPos: r3(s.endPos),
      startTs: s.startTs,
      endTs: s.endTs,
      isComplete: s.isComplete,
      tests: s.tests,
      lapTimeSeconds: s.lapTimeMs === null ? null : r3(s.lapTimeMs / 1000),
      suspect: s.suspect,
      crossesGap: s.crossesGap,
      notes: s.notes,
    })),
  };
}

export function cornersResponse(a: StintAnalysis) {
  return {
    trackLengthM: rM(a.track.trackLength),
    perLapAgreement: r3(a.corners.perLapAgreement),
    perLapCornerCounts: a.corners.perLapCornerCounts,
    corners: a.corners.corners.map((c) => ({
      id: c.id,
      entryPos: r3(c.entryPos),
      apexPos: r3(c.apexPos),
      exitPos: r3(c.exitPos),
      entryM: rM(c.entryM),
      apexM: rM(c.apexM),
      exitM: rM(c.exitM),
      lengthM: rM(c.lengthM),
      apexSteeringDeg: r1(c.apexSteeringDeg),
      peakLateralProxy: r1(c.peakLatProxy),
      minMedianSpeedKmh: r1(c.minMedianSpeed),
      exitLowConfidence: c.exitLowConfidence,
    })),
  };
}

export function lossResponse(a: StintAnalysis) {
  const l = a.loss;
  return {
    best: { lapField: l.best.lapField, segmentIndex: l.best.segmentIndex, lapTimeSeconds: r3(l.best.lapTimeMs / 1000) },
    worst: { lapField: l.worst.lapField, segmentIndex: l.worst.segmentIndex, lapTimeSeconds: r3(l.worst.lapTimeMs / 1000) },
    totalDeltaSeconds: r3(l.totalDeltaMs / 1000),
    biggestLossCornerId: l.biggestLossCornerId,
    attributions: l.attributions.map((at) => ({
      id: at.id,
      kind: at.kind,
      entryM: rM(at.entryM),
      exitM: rM(at.exitM),
      deltaMs: Math.round(at.deltaMs),
      confidence: at.confidence,
    })),
    cornerDiagnostics: l.cornerDiagnostics.map((d) => ({
      cornerId: d.cornerId,
      deltaMs: Math.round(d.deltaMs),
      brakeAppliedBest: d.brakeAppliedBest,
      brakeAppliedWorst: d.brakeAppliedWorst,
      brakePointBestM: rMOrNull(d.brakePointBestM),
      brakePointWorstM: rMOrNull(d.brakePointWorstM),
      brakePointDeltaM: rMOrNull(d.brakePointDeltaM),
      minApexSpeedBestKmh: r1(d.minApexSpeedBest),
      minApexSpeedWorstKmh: r1(d.minApexSpeedWorst),
      apexSpeedDeltaKmh: r1(d.apexSpeedDelta),
      throttleReapplyBestM: rMOrNull(d.throttleReapplyBestM),
      throttleReapplyWorstM: rMOrNull(d.throttleReapplyWorstM),
      throttleReapplyDeltaM: rMOrNull(d.throttleReapplyDeltaM),
      steeringWobbleBest: r2(d.steeringWobbleBest),
      steeringWobbleWorst: r2(d.steeringWobbleWorst),
      steeringLineOffsetBest: r2(d.steeringLineOffsetBest),
      steeringLineOffsetWorst: r2(d.steeringLineOffsetWorst),
      tyreStateWorstC: {
        fl: r1(d.tyreStateWorstC.fl),
        fr: r1(d.tyreStateWorstC.fr),
        rl: r1(d.tyreStateWorstC.rl),
        rr: r1(d.tyreStateWorstC.rr),
      },
      confidence: d.confidence,
    })),
  };
}

export function radioResponse(a: StintAnalysis) {
  const rc = a.radio;
  return {
    call: rc.call,
    source: rc.source,
    findings: rc.findings,
    grounding: rc.grounding,
    ...(rc.llmRejected ? { llmRejected: rc.llmRejected } : {}),
  };
}
