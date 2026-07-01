import type { RadioFindings } from "./findings.ts";

/**
 * The grounding validator: given a radio line and the findings it was supposed
 * to be built from, confirm that EVERY number and EVERY corner reference in the
 * text traces back to a value in the findings. This is what makes the LLM
 * phrasing path safe — a hallucinated corner ("T5") or a wrong number ("180
 * km/h" when it was 177) is rejected, and we fall back to the template.
 */

// How close a spoken number must be to an allowed value to count as grounded.
// Findings are already rounded to presentation precision, so the only slack
// needed is float noise; 0.5 absorbs that while still rejecting a genuinely
// different figure (e.g. 180 vs 177). Widening this would start letting wrong
// numbers pass as "close enough".
export const NUMBER_TOLERANCE = 0.5;

export interface GroundingResult {
  readonly grounded: boolean;
  readonly checkedNumbers: readonly number[];
  readonly checkedCorners: readonly string[];
  readonly ungroundedNumbers: readonly number[];
  readonly ungroundedCorners: readonly string[];
}

/** Every numeric value the radio is allowed to state, drawn from the findings. */
function allowedNumbers(f: RadioFindings): number[] {
  const nums: number[] = [f.worstLapField, f.bestLapField, f.totalLossTenths];
  if (f.focus) {
    const c = f.focus;
    nums.push(c.ordinal, c.apexM, c.lossTenths, c.apexSpeedWorst, c.apexSpeedBest, c.apexSpeedDeltaKmh);
    if (c.brakePointWorstM !== null) nums.push(c.brakePointWorstM);
    if (c.brakePointDeltaM !== null) nums.push(Math.abs(c.brakePointDeltaM));
    if (c.throttleReapplyDeltaM !== null) nums.push(Math.abs(c.throttleReapplyDeltaM));
  }
  return nums;
}

function allowedCorners(f: RadioFindings): Set<string> {
  return new Set(f.focus ? [f.focus.id.toUpperCase()] : []);
}

/** Corner tokens like "T2" (case-insensitive). */
const CORNER_RE = /\bT(\d+)\b/gi;
/** Numeric tokens: integers or decimals (optionally signed). */
const NUMBER_RE = /-?\d+(?:\.\d+)?/g;

export function validateGrounding(text: string, findings: RadioFindings): GroundingResult {
  const okCorners = allowedCorners(findings);
  const okNumbers = allowedNumbers(findings);

  // Corner references first, so their digits aren't re-counted as bare numbers.
  const checkedCorners: string[] = [];
  const ungroundedCorners: string[] = [];
  for (const m of text.matchAll(CORNER_RE)) {
    const token = `T${m[1]}`.toUpperCase();
    checkedCorners.push(token);
    if (!okCorners.has(token)) ungroundedCorners.push(token);
  }

  const withoutCorners = text.replace(CORNER_RE, " ");
  const checkedNumbers: number[] = [];
  const ungroundedNumbers: number[] = [];
  for (const m of withoutCorners.matchAll(NUMBER_RE)) {
    const value = Number(m[0]);
    checkedNumbers.push(value);
    const grounded = okNumbers.some((a) => Math.abs(a - value) <= NUMBER_TOLERANCE);
    if (!grounded) ungroundedNumbers.push(value);
  }

  return {
    grounded: ungroundedNumbers.length === 0 && ungroundedCorners.length === 0,
    checkedNumbers,
    checkedCorners,
    ungroundedNumbers,
    ungroundedCorners,
  };
}
