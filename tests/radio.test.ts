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

  test("REJECTS a fabricated value close to a small allowed integer (exact match)", () => {
    // 3.4 is not any findings value; it must NOT be grounded by proximity to
    // worstLapField 3. This is the hole a 0.5 tolerance would open.
    const text = "You lost 3.4 tenths at T2.";
    const r = validateGrounding(text, findings);
    expect(r.grounded).toBe(false);
    expect(r.ungroundedNumbers).toContain(3.4);
  });

  test("REJECTS spelled-out numbers that bypass the digit regex", () => {
    const text = "You lost four tenths at turn five, half a second at the apex.";
    const r = validateGrounding(text, findings);
    expect(r.grounded).toBe(false);
    expect(r.spelledNumbers).toContain("four");
    expect(r.spelledNumbers).toContain("five");
    expect(r.spelledNumbers).toContain("half");
  });

  test("does not flag the unit 'tenths' as a spelled number", () => {
    const text = "Lap 3, 5.5 tenths off, 4.4 at T2.";
    expect(validateGrounding(text, findings).spelledNumbers).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

function mkFocus(over: Partial<RadioFindings["focus"] & object> = {}): NonNullable<RadioFindings["focus"]> {
  return {
    id: "T4",
    ordinal: 4,
    apexM: 1930,
    lossTenths: 1.1,
    apexSpeedWorst: 150,
    apexSpeedBest: 151,
    apexSpeedDeltaKmh: 1,
    brakeAppliedBest: true,
    brakeAppliedWorst: true,
    brakePointWorstM: 1780,
    brakePointDeltaM: 5,
    throttleReapplyDeltaM: null,
    confidence: "high",
    ...over,
  };
}
function mkFindings(focus: RadioFindings["focus"]): RadioFindings {
  return { worstLapField: 3, bestLapField: 2, totalLossTenths: 5.5, focus };
}

describe("radio template: brake-point wording matches the sign contract", () => {
  test("positive delta (worst brakes later) reads 'later'", () => {
    const text = renderTemplate(mkFindings(mkFocus({ brakePointDeltaM: 12, brakePointWorstM: 1785 })));
    expect(text).toContain("12 metres later");
    expect(text).not.toContain("12 metres earlier");
    expect(validateGrounding(text, mkFindings(mkFocus({ brakePointDeltaM: 12, brakePointWorstM: 1785 }))).grounded).toBe(true);
  });

  test("negative delta (worst brakes earlier) reads 'earlier', printing abs", () => {
    const f = mkFindings(mkFocus({ brakePointDeltaM: -8, brakePointWorstM: 1770 }));
    const text = renderTemplate(f);
    expect(text).toContain("8 metres earlier");
    expect(text).not.toContain("-8");
    expect(validateGrounding(text, f).grounded).toBe(true);
  });
});

describe("radio template: never emits an ungrounded number (property over fixtures)", () => {
  const fixtures: RadioFindings[] = [
    findings, // headline: worst braked, best didn't
    mkFindings(mkFocus({ brakePointDeltaM: 12 })), // later
    mkFindings(mkFocus({ brakePointDeltaM: -8 })), // earlier
    mkFindings(mkFocus({ brakePointDeltaM: null, brakePointWorstM: null })), // no brake sentence
    mkFindings(mkFocus({ throttleReapplyDeltaM: 20 })), // throttle sentence
    mkFindings(mkFocus({ confidence: "low" })), // low-confidence suffix
    mkFindings(mkFocus({ brakeAppliedBest: false, brakeAppliedWorst: false, brakePointWorstM: null, brakePointDeltaM: null })),
    { worstLapField: 4, bestLapField: 1, totalLossTenths: 3.0, focus: null }, // spread
  ];

  for (const [i, f] of fixtures.entries()) {
    test(`fixture ${i} template is fully grounded`, () => {
      const r = validateGrounding(renderTemplate(f), f);
      expect(r.grounded).toBe(true);
    });
  }
});
