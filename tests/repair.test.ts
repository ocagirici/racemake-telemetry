import { describe, expect, test } from "bun:test";
import { GAP_MS, repair } from "../src/repair.ts";
import type { Frame } from "../src/types.ts";

/**
 * A synthetic clean frame stream: constant-cadence, steadily advancing pos at a
 * realistic dpos, steady speed. We then inject the two known corruption patterns
 * (a speed spike and a pos back-jump) and assert the repair catches exactly them.
 */
function cleanStream(n: number, opts: { dtMs?: number; dpos?: number; spd?: number } = {}): Frame[] {
  const dtMs = opts.dtMs ?? 55;
  const dpos = opts.dpos ?? 0.0007;
  const spd = opts.spd ?? 256;
  const frames: Frame[] = [];
  for (let i = 0; i < n; i++) {
    frames.push({
      ts: i * dtMs,
      lap: 0,
      pos: +(0.1 + i * dpos).toFixed(6),
      // small deterministic jitter so MAD > 0 (mirrors real sensor noise)
      spd: spd + (i % 2 === 0 ? 0.1 : -0.1),
      thr: 1,
      brk: 0,
      str: 5 + (i % 2 === 0 ? 0.1 : -0.1),
      gear: 4,
      rpm: 9000,
      tyres: { fl: 80, fr: 80, rl: 80, rr: 80 },
    });
  }
  return frames;
}

describe("repair: speed spike (the 4021 km/h pattern)", () => {
  test("replaces a single-frame speed spike with a neighbor-interpolated value", () => {
    const frames = cleanStream(40);
    const spikeIdx = 20;
    frames[spikeIdx] = { ...frames[spikeIdx]!, spd: 4021.4 };
    const { frames: fixed, repairs } = repair(frames);

    const spdRepair = repairs.find((r) => r.index === spikeIdx && r.channel === "spd");
    expect(spdRepair).toBeDefined();
    expect(spdRepair!.rawValue).toBe(4021.4);
    // repaired back to the ~256 neighborhood
    expect(fixed[spikeIdx]!.spd).toBeGreaterThan(255);
    expect(fixed[spikeIdx]!.spd).toBeLessThan(257);
  });

  test("the spike repair is corroborated by the spd-vs-position physics check", () => {
    const frames = cleanStream(40);
    frames[20] = { ...frames[20]!, spd: 4021.4 };
    const { repairs } = repair(frames);
    const spdRepair = repairs.find((r) => r.index === 20 && r.channel === "spd");
    expect(spdRepair!.detectors).toContain("hampel");
    expect(spdRepair!.detectors).toContain("spd-vs-position");
  });
});

describe("repair: pos back-jump (the 0.659->0.639->0.660 pattern)", () => {
  test("repairs the pos dip and does NOT touch the continuous speed channel", () => {
    const frames = cleanStream(40);
    const idx = 20;
    const good = frames[idx]!.pos;
    frames[idx] = { ...frames[idx]!, pos: +(good - 0.02).toFixed(6) }; // back-jump
    const { frames: fixed, repairs } = repair(frames);

    const posRepair = repairs.find((r) => r.index === idx && r.channel === "pos");
    expect(posRepair).toBeDefined();
    // repaired pos sits between its neighbors again (monotonic restored)
    expect(fixed[idx]!.pos).toBeGreaterThan(fixed[idx - 1]!.pos);
    expect(fixed[idx]!.pos).toBeLessThan(fixed[idx + 1]!.pos);
    // speed was continuous through the glitch -> must not be flagged
    expect(repairs.some((r) => r.index === idx && r.channel === "spd")).toBe(false);
  });
});

describe("repair: does not touch legitimate signals", () => {
  test("a real multi-frame braking event is not flagged (return-to-trend guard)", () => {
    const frames = cleanStream(40);
    // speed steps down and STAYS down for several frames (real braking)
    for (let i = 20; i < 26; i++) frames[i] = { ...frames[i]!, spd: 150 + (i % 2) * 0.1 };
    const { repairs } = repair(frames);
    expect(repairs.some((r) => r.channel === "spd")).toBe(false);
  });

  test("a perfectly clean stream produces zero repairs", () => {
    const { repairs } = repair(cleanStream(50));
    expect(repairs).toHaveLength(0);
  });
});

describe("repair: materiality gate (smooth channels)", () => {
  // A stream where rpm carries realistic small frame-to-frame noise (~40 rpm),
  // so a single ~55 rpm blip is statistically >5 MAD but physically negligible,
  // while a garbage 64510 reading is a real corruption.
  function rpmStream(n: number): Frame[] {
    const frames = cleanStream(n);
    return frames.map((f, i) => ({ ...f, rpm: 8700 + ((i * 37) % 5) * 10 - 20 }));
  }

  test("ignores a sub-percent single-frame rpm blip (noise, not corruption)", () => {
    const frames = rpmStream(40);
    frames[20] = { ...frames[20]!, rpm: frames[20]!.rpm + 55 };
    const { repairs } = repair(frames);
    expect(repairs.some((r) => r.channel === "rpm")).toBe(false);
  });

  test("repairs a gross rpm glitch (the 64510 corrupted-packet pattern)", () => {
    const frames = rpmStream(40);
    frames[20] = { ...frames[20]!, rpm: 64510 };
    const { repairs } = repair(frames);
    expect(repairs.some((r) => r.index === 20 && r.channel === "rpm")).toBe(true);
  });
});

describe("repair: recording gaps", () => {
  test("detects a gap and never interpolates across it", () => {
    const frames = cleanStream(40);
    // open a 2 s gap after frame 19 by pushing all later timestamps forward
    for (let i = 20; i < frames.length; i++) {
      frames[i] = { ...frames[i]!, ts: frames[i]!.ts + 2000 };
    }
    const { gaps, repairs } = repair(frames);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.beforeIndex).toBe(19);
    expect(gaps[0]!.afterIndex).toBe(20);
    expect(gaps[0]!.durationMs).toBeGreaterThan(GAP_MS);
    // the frame right after the gap is a run boundary -> not repaired
    expect(repairs.some((r) => r.index === 20)).toBe(false);
  });

  test("a spike inside one run is still repaired when a gap exists elsewhere", () => {
    const frames = cleanStream(60);
    for (let i = 30; i < frames.length; i++) frames[i] = { ...frames[i]!, ts: frames[i]!.ts + 2000 };
    frames[45] = { ...frames[45]!, spd: 4021.4 };
    const { repairs } = repair(frames);
    expect(repairs.some((r) => r.index === 45 && r.channel === "spd")).toBe(true);
  });
});
