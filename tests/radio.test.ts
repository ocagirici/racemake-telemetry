import { describe, expect, test } from "bun:test";
import type { RadioFindings } from "../src/radio/findings.ts";
import { validateGrounding } from "../src/radio/grounding.ts";
import { renderTemplate } from "../src/radio/template.ts";

const findings: RadioFindings = {
  worstLapField: 3,
  bestLapField: 2,
  totalLossTenths: 5.5,
  focus: {
    id: "T2",
    ordinal: 2,
    apexM: 860,
    lossTenths: 4.4,
    apexSpeedWorst: 177,
    apexSpeedBest: 214,
    apexSpeedDeltaKmh: 37,
    brakeAppliedBest: false,
    brakeAppliedWorst: true,
    brakePointWorstM: 725,
    brakePointDeltaM: 10,
    throttleReapplyDeltaM: 15,
    confidence: "high",
  },
};

describe("grounding validator", () => {
  test("passes text that only uses numbers and corners from the findings", () => {
    const text =
      "Lap 3, you're 5.5 tenths off. 4.4 of that is at T2 around 860 metres — 177 against 214, 37 slower at the apex.";
    const r = validateGrounding(text, findings);
    expect(r.grounded).toBe(true);
    expect(r.ungroundedNumbers).toHaveLength(0);
    expect(r.ungroundedCorners).toHaveLength(0);
  });

  test("REJECTS a fabricated corner reference", () => {
    const text = "You lost 4.4 tenths at T5, 37 km/h slow at the apex.";
    const r = validateGrounding(text, findings);
    expect(r.grounded).toBe(false);
    expect(r.ungroundedCorners).toContain("T5");
  });

  test("REJECTS a wrong number", () => {
    const text = "At T2 you were 180 against 214 — 37 down at the apex."; // 180 is fabricated (was 177)
    const r = validateGrounding(text, findings);
    expect(r.grounded).toBe(false);
    expect(r.ungroundedNumbers).toContain(180);
  });

  test("the deterministic template always passes its own grounding", () => {
    const text = renderTemplate(findings);
    const r = validateGrounding(text, findings);
    expect(r.grounded).toBe(true);
  });

  test("template mentions the focus corner, tenths lost and apex speeds", () => {
    const text = renderTemplate(findings);
    expect(text).toContain("T2");
    expect(text).toContain("4.4");
    expect(text).toContain("177");
    expect(text).toContain("214");
  });

  test("accepts 'turn 2' phrasing via the corner ordinal", () => {
    const text = "Turn 2 is costing you 4.4 tenths, 37 km/h at the apex.";
    const r = validateGrounding(text, findings);
    expect(r.grounded).toBe(true);
  });

  test("a findings with no focus corner still renders and grounds", () => {
    const spread: RadioFindings = { worstLapField: 3, bestLapField: 2, totalLossTenths: 2.0, focus: null };
    const text = renderTemplate(spread);
    expect(validateGrounding(text, spread).grounded).toBe(true);
  });
});
