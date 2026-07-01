import type { CornerDetection } from "../corners.ts";
import type { LossAnalysis } from "../compare.ts";

/**
 * RadioFindings is the ONLY source of numbers the radio call may speak. Both the
 * template generator and the (optional) LLM phrasing read from it, and the
 * grounding validator checks the produced text against it. Every value is
 * pre-rounded to the precision the radio uses, so "grounded" means "traces to a
 * value in here", exactly.
 */
export interface RadioFindings {
  readonly worstLapField: number;
  readonly bestLapField: number;
  readonly totalLossTenths: number; // seconds*10, 1 decimal
  readonly focus: FocusCorner | null;
}

export interface FocusCorner {
  readonly id: string; // "T2"
  readonly ordinal: number; // 2  (so "turn 2" is groundable too)
  readonly apexM: number; // metres, rounded to 5
  readonly lossTenths: number; // seconds*10, 1 decimal
  readonly apexSpeedWorst: number; // km/h, integer
  readonly apexSpeedBest: number; // km/h, integer
  readonly apexSpeedDeltaKmh: number; // |worst-best|, integer
  readonly brakeAppliedBest: boolean;
  readonly brakeAppliedWorst: boolean;
  readonly brakePointWorstM: number | null; // metres, rounded to 5
  readonly brakePointDeltaM: number | null; // signed metres, rounded to 5 (+ = later)
  readonly throttleReapplyDeltaM: number | null; // signed metres, rounded to 5 (+ = later)
  readonly confidence: "high" | "low";
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const round5 = (x: number) => Math.round(x / 5) * 5;
const roundInt = (x: number) => Math.round(x);

export function buildFindings(loss: LossAnalysis, detection: CornerDetection): RadioFindings {
  const focusId = loss.biggestLossCornerId;
  const corner = detection.corners.find((c) => c.id === focusId);
  const diag = loss.cornerDiagnostics.find((d) => d.cornerId === focusId);

  let focus: FocusCorner | null = null;
  if (corner && diag) {
    focus = {
      id: corner.id,
      ordinal: Number(corner.id.slice(1)),
      apexM: round5(corner.apexM),
      lossTenths: round1(diag.deltaMs / 100),
      apexSpeedWorst: roundInt(diag.minApexSpeedWorst),
      apexSpeedBest: roundInt(diag.minApexSpeedBest),
      apexSpeedDeltaKmh: roundInt(Math.abs(diag.apexSpeedDelta)),
      brakeAppliedBest: diag.brakeAppliedBest,
      brakeAppliedWorst: diag.brakeAppliedWorst,
      brakePointWorstM: diag.brakePointWorstM === null ? null : round5(diag.brakePointWorstM),
      brakePointDeltaM: diag.brakePointDeltaM === null ? null : round5(diag.brakePointDeltaM),
      throttleReapplyDeltaM:
        diag.throttleReapplyDeltaM === null ? null : round5(diag.throttleReapplyDeltaM),
      confidence: diag.confidence,
    };
  }

  return {
    worstLapField: loss.worst.lapField,
    bestLapField: loss.best.lapField,
    totalLossTenths: round1(loss.totalDeltaMs / 100),
    focus,
  };
}
