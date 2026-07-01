import type { RadioFindings } from "./findings.ts";

/**
 * The grounding validator: given a radio line and the findings it was supposed
 * to be built from, confirm that EVERY number and EVERY corner reference in the
 * text traces back to a value in the findings. This is what makes the LLM
 * phrasing path safe — a hallucinated corner ("T5"), a wrong number ("180 km/h"
 * when it was 177), or a spelled-out number ("four tenths") is rejected and we
 * fall back to the deterministic template.
 */

// Numbers must match a findings value EXACTLY (1e-9 absorbs only float
// representation). Findings are pre-rounded to presentation precision and the
// LLM is handed exactly those values, so there is no legitimate rounding slack
// to allow. A wider tolerance is actively harmful: with small allowed integers
// present (lap fields 2/3, a corner ordinal), a 0.5 tolerance would falsely
// ground "3.4 tenths" (|3.4 - 3| <= 0.5) — a fabricated figure passing as real.
export const NUMBER_TOLERANCE = 1e-9;

export interface GroundingResult {
  readonly grounded: boolean;
  readonly checkedNumbers: readonly number[];
  readonly checkedCorners: readonly string[];
  readonly ungroundedNumbers: readonly number[];
  readonly ungroundedCorners: readonly string[];
  /** Spelled-out quantities ("four", "half") — always rejected, see below. */
  readonly spelledNumbers: readonly string[];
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
/**
 * Spelled-out numbers. Digits are requested of the LLM but the validator is the
 * guarantee, not the prompt — a number written as a word bypasses NUMBER_RE
 * entirely ("four tenths at turn five" has no digit and no T-token), so it would
 * otherwise validate as grounded. We reject on any match. A false rejection is
 * free: the template fallback is always correct. "tenths" (the unit, plural) is
 * deliberately not matched; "tenth" (a vague singular quantity) is.
 */
const SPELLED_NUMBER_RE =
  /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|half|couple|tenth)\b/gi;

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

  const spelledNumbers = [...text.matchAll(SPELLED_NUMBER_RE)].map((m) => m[0]!.toLowerCase());

  return {
    grounded: ungroundedNumbers.length === 0 && ungroundedCorners.length === 0 && spelledNumbers.length === 0,
    checkedNumbers,
    checkedCorners,
    ungroundedNumbers,
    ungroundedCorners,
    spelledNumbers,
  };
}
