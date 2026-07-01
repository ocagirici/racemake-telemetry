import type { RadioFindings } from "./findings.ts";

/**
 * Deterministic radio-call generator. Composes the coaching line strictly from
 * the findings — every number printed here comes from a field of `findings`, so
 * the output is grounded by construction and always passes the validator. This
 * is both the no-key default and the fallback when LLM output fails grounding.
 */
export function renderTemplate(f: RadioFindings): string {
  if (f.focus === null) {
    return `Lap ${f.worstLapField} is ${fmt1(f.totalLossTenths)} tenths off your best, but it's spread across the lap — nothing to single out.`;
  }
  const c = f.focus;
  const parts: string[] = [];
  parts.push(
    `Lap ${f.worstLapField}: ${fmt1(f.totalLossTenths)} tenths off your best, ` +
      `and ${fmt1(c.lossTenths)} of that is right at ${c.id}, around ${c.apexM} metres in.`,
  );
  parts.push(
    `You're ${c.apexSpeedDeltaKmh} k-p-h slower at the apex there — ` +
      `${c.apexSpeedWorst} against ${c.apexSpeedBest} on your best lap.`,
  );
  // The headline case: worst braked where best stayed off the brakes. Prefer it
  // over the metric brake-point delta (which is null when best never braked).
  if (c.brakeAppliedWorst && !c.brakeAppliedBest && c.brakePointWorstM !== null) {
    parts.push(`You're on the brakes at ${c.brakePointWorstM} metres where your best lap stays off them.`);
  } else if (c.brakePointDeltaM !== null && c.brakePointWorstM !== null) {
    // Contract (compare.ts/findings.ts): brakePointDeltaM > 0 means worst brakes
    // LATER (deeper), < 0 means EARLIER (the classic time-loss case).
    if (c.brakePointDeltaM > 0) {
      parts.push(`You're braking ${c.brakePointDeltaM} metres later, at ${c.brakePointWorstM} metres.`);
    } else if (c.brakePointDeltaM < 0) {
      parts.push(`You're braking ${Math.abs(c.brakePointDeltaM)} metres earlier, at ${c.brakePointWorstM} metres.`);
    }
  }
  if (c.throttleReapplyDeltaM !== null && c.throttleReapplyDeltaM > 0) {
    parts.push(`And back to power ${c.throttleReapplyDeltaM} metres later on exit.`);
  }
  parts.push(`Clean up ${c.id} and the lap comes back to you.`);
  if (c.confidence === "low") parts.push(`(Low confidence — a recording gap overlaps that section.)`);
  return parts.join(" ");
}

function fmt1(x: number): string {
  return (Math.round(x * 10) / 10).toString();
}
