import { describe, expect, test } from "bun:test";
import { segmentLaps } from "../src/segment.ts";
import type { Frame } from "../src/types.ts";

/**
 * Build a stream from "chunks" of pos values. Each chunk advances pos upward;
 * the drop between one chunk's last pos (~1) and the next chunk's first (~0) is a
 * wrap, so N chunks -> N segments. ts advances at a fixed cadence throughout.
 */
function build(chunks: { pos: number[]; spd: number[]; lap: number }[]): Frame[] {
  const frames: Frame[] = [];
  let ts = 0;
  for (const c of chunks) {
    for (let i = 0; i < c.pos.length; i++) {
      frames.push({
        ts,
        lap: c.lap,
        pos: c.pos[i]!,
        spd: c.spd[i]!,
        thr: 1,
        brk: 0,
        str: 5,
        gear: 4,
        rpm: 9000,
        tyres: { fl: 80, fr: 80, rl: 80, rr: 80 },
      });
      ts += 55;
    }
  }
  return frames;
}

/** A full lap's pos ramp from `from` to ~0.999 in `n` steps. */
function ramp(from: number, to: number, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(+(from + ((to - from) * i) / (n - 1)).toFixed(5));
  return out;
}
const flat = (v: number, n: number) => Array.from({ length: n }, () => v);

describe("segmentLaps: classification", () => {
  test("out-lap (starts mid-track) fails coverage only", () => {
    const frames = build([
      { pos: ramp(0.4, 0.999, 200), spd: flat(200, 200), lap: 0 }, // out-lap
      { pos: ramp(0.001, 0.999, 300), spd: flat(200, 300), lap: 1 }, // clean
      { pos: ramp(0.001, 0.999, 300), spd: flat(200, 300), lap: 2 }, // clean
    ]);
    const { segments } = segmentLaps(frames);
    expect(segments[0]!.kind).toBe("out-lap");
    expect(segments[0]!.tests.fullCoverage).toBe(false);
    expect(segments[0]!.tests.continuity).toBe(true);
    expect(segments[0]!.tests.racingPace).toBe(true);
  });

  test("in-lap (ends mid-track in a stop) is classified in-lap", () => {
    const frames = build([
      { pos: ramp(0.001, 0.999, 300), spd: flat(200, 300), lap: 0 },
      { pos: ramp(0.001, 0.999, 300), spd: flat(200, 300), lap: 1 },
      // in-lap: rises only to 0.42, decelerating to a stop over the last ~3 s
      { pos: [...ramp(0.001, 0.42, 200)], spd: [...flat(200, 140), ...ramp(200, 0, 60)], lap: 2 },
    ]);
    const { segments } = segmentLaps(frames);
    const last = segments[segments.length - 1]!;
    expect(last.kind).toBe("in-lap");
    expect(last.tests.fullCoverage).toBe(false);
  });

  test("clean full laps are racing-laps with correct count", () => {
    const frames = build([
      { pos: ramp(0.4, 0.999, 200), spd: flat(200, 200), lap: 0 },
      { pos: ramp(0.001, 0.999, 300), spd: flat(200, 300), lap: 1 },
      { pos: ramp(0.001, 0.999, 300), spd: flat(200, 300), lap: 2 },
      { pos: ramp(0.001, 0.999, 300), spd: flat(200, 300), lap: 3 },
      { pos: ramp(0.001, 0.42, 120), spd: flat(200, 120), lap: 4 },
    ]);
    const { segments, cleanLapIndices } = segmentLaps(frames);
    expect(cleanLapIndices).toEqual([1, 2, 3]);
    for (const i of cleanLapIndices) expect(segments[i]!.kind).toBe("racing-lap");
  });

  test("mid-lap spin has full coverage but fails pace -> anomalous", () => {
    // full 0->1 coverage, but a >2 s near-stop in the middle (a spin)
    const spinPos = ramp(0.001, 0.999, 300);
    const spinSpd = [...flat(200, 140), ...flat(5, 40), ...flat(200, 120)]; // 40*55ms = 2.2 s stopped
    const frames = build([
      { pos: ramp(0.001, 0.999, 300), spd: flat(200, 300), lap: 0 },
      { pos: spinPos, spd: spinSpd, lap: 1 },
      { pos: ramp(0.001, 0.999, 300), spd: flat(200, 300), lap: 2 },
    ]);
    const { segments } = segmentLaps(frames);
    expect(segments[1]!.tests.fullCoverage).toBe(true);
    expect(segments[1]!.tests.racingPace).toBe(false);
    expect(segments[1]!.kind).toBe("anomalous");
  });
});

describe("segmentLaps: lap-time consistency", () => {
  test("flags a complete lap whose time is a 3-MAD outlier as suspect", () => {
    // three near-consistent laps (slightly different lengths, like real ones) and
    // one much slower complete lap
    const frames = build([
      { pos: ramp(0.4, 0.999, 200), spd: flat(200, 200), lap: 0 },
      { pos: ramp(0.001, 0.999, 300), spd: flat(200, 300), lap: 1 },
      { pos: ramp(0.001, 0.999, 304), spd: flat(200, 304), lap: 2 },
      { pos: ramp(0.001, 0.999, 296), spd: flat(200, 296), lap: 3 },
      // a lap that takes far longer (many more frames -> larger s/f-to-s/f time)
      { pos: ramp(0.001, 0.999, 600), spd: flat(200, 600), lap: 4 },
      { pos: ramp(0.001, 0.5, 100), spd: flat(200, 100), lap: 5 },
    ]);
    const { segments } = segmentLaps(frames);
    const suspects = segments.filter((s) => s.suspect);
    expect(suspects).toHaveLength(1);
    expect(suspects[0]!.kind).toBe("suspect-lap");
    expect(suspects[0]!.lapField).toBe(4);
  });

  test("does not trust lap field: reports a skipped lap number", () => {
    const clean = { pos: ramp(0.001, 0.999, 300), spd: flat(200, 300) };
    const frames = build([
      { ...clean, lap: 0 },
      { ...clean, lap: 2 }, // recorder skipped lap 1
      { ...clean, lap: 3 },
    ]);
    const { segments } = segmentLaps(frames);
    expect(segments[1]!.notes.some((n) => n.includes("lap field jumped"))).toBe(true);
  });
});
