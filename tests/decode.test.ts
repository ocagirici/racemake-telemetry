import { describe, expect, test } from "bun:test";
import { decode, TYRE_TEMP_SCALE } from "../src/decode.ts";
import type { RawFrame, RawStint } from "../src/types.ts";

function rawFrame(overrides: Partial<RawFrame> = {}): RawFrame {
  return {
    ts: 0,
    lap: 0,
    pos: 0.4,
    spd: 55.2,
    thr: 1,
    brk: 0,
    str: 0.2,
    gear: 2,
    rpm: 8716,
    tyres: { fl: 579, fr: 551, rl: 574, rr: 541 },
    ...overrides,
  };
}

function rawStint(frames: RawFrame[]): RawStint {
  return {
    schema: "racemake.telemetry.stint.v1",
    recorder: { name: "test", version: "0" },
    session_id: "test",
    note: "test",
    frame_count: frames.length,
    frames,
  };
}

describe("decode: tyre deci-degree decoding", () => {
  test("divides every corner temperature by 10 exactly once", () => {
    const { frames } = decode(rawStint([rawFrame()]));
    expect(frames[0]!.tyres).toEqual({ fl: 57.9, fr: 55.1, rl: 57.4, rr: 54.1 });
  });

  test("scale constant is 10", () => {
    expect(TYRE_TEMP_SCALE).toBe(10);
  });

  test("does not alter non-tyre channels", () => {
    const { frames } = decode(rawStint([rawFrame({ spd: 123.4, str: -12.5 })]));
    expect(frames[0]!.spd).toBe(123.4);
    expect(frames[0]!.str).toBe(-12.5);
  });
});

describe("decode: ordering and duplicate removal", () => {
  test("sorts frames by ts ascending", () => {
    const { frames, reordered } = decode(
      rawStint([rawFrame({ ts: 200 }), rawFrame({ ts: 50 }), rawFrame({ ts: 100 })]),
    );
    expect(frames.map((f) => f.ts)).toEqual([50, 100, 200]);
    expect(reordered).toBe(true);
  });

  test("reordered is false when already ascending", () => {
    const { reordered } = decode(rawStint([rawFrame({ ts: 0 }), rawFrame({ ts: 55 })]));
    expect(reordered).toBe(false);
  });

  test("drops exact duplicate frames but keeps distinct same-ts frames", () => {
    const dupA = rawFrame({ ts: 100, pos: 0.5 });
    const dupB = rawFrame({ ts: 100, pos: 0.5 });
    const distinct = rawFrame({ ts: 100, pos: 0.6 });
    const { frames, droppedDuplicates } = decode(rawStint([dupA, dupB, distinct]));
    expect(droppedDuplicates).toBe(1);
    expect(frames).toHaveLength(2);
    expect(frames.map((f) => f.pos)).toEqual([0.5, 0.6]);
  });
});
