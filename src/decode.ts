import type { Frame, RawFrame, RawStint } from "./types.ts";

/**
 * Tyre temperatures arrive as fixed-point deci-degrees: the recorder computes
 * `(celsius * 10)` and packs it into an i16. So wire `579` -> 57.9 C. We divide
 * by exactly this at ingestion and nowhere else.
 *
 * Derivation: the brief documents the encoder, and the data confirms it — raw
 * tyre values sit in the 500–900 band all stint, which is physically absurd as
 * Celsius (tyres live ~50–110 C) but exactly right as deci-degrees. If this
 * constant were wrong (say 100), every downstream temperature and every "tyres
 * cold/hot" narrative would be off by 10x. It is deliberately the very first
 * transformation so nothing can compute on the raw integer by accident.
 */
export const TYRE_TEMP_SCALE = 10;

function decodeFrame(raw: RawFrame): Frame {
  return {
    ts: raw.ts,
    lap: raw.lap,
    pos: raw.pos,
    spd: raw.spd,
    thr: raw.thr,
    brk: raw.brk,
    str: raw.str,
    gear: raw.gear,
    rpm: raw.rpm,
    tyres: {
      fl: raw.tyres.fl / TYRE_TEMP_SCALE,
      fr: raw.tyres.fr / TYRE_TEMP_SCALE,
      rl: raw.tyres.rl / TYRE_TEMP_SCALE,
      rr: raw.tyres.rr / TYRE_TEMP_SCALE,
    },
  };
}

/** Two frames are exact duplicates iff every scalar channel matches. */
function sameFrame(a: Frame, b: Frame): boolean {
  return (
    a.ts === b.ts &&
    a.lap === b.lap &&
    a.pos === b.pos &&
    a.spd === b.spd &&
    a.thr === b.thr &&
    a.brk === b.brk &&
    a.str === b.str &&
    a.gear === b.gear &&
    a.rpm === b.rpm &&
    a.tyres.fl === b.tyres.fl &&
    a.tyres.fr === b.tyres.fr &&
    a.tyres.rl === b.tyres.rl &&
    a.tyres.rr === b.tyres.rr
  );
}

export interface DecodeResult {
  readonly frames: readonly Frame[];
  readonly droppedDuplicates: number;
  /** True if the incoming `ts` order was not already ascending. */
  readonly reordered: boolean;
}

/**
 * decode(): the ingestion boundary.
 *   1. decode tyre temps to Celsius (see TYRE_TEMP_SCALE)
 *   2. sort by `ts` ascending (a stream may arrive out of order)
 *   3. drop exact duplicate frames
 *
 * We sort by `ts` and NOT by `lap`/`pos` — `ts` is the recorder's monotonic
 * clock and the one field we trust for ordering; `lap` is explicitly untrusted
 * and `pos` wraps. Duplicate removal is "exact match on every channel" so we
 * never merge two genuinely distinct samples that merely share a timestamp.
 */
export function decode(raw: RawStint): DecodeResult {
  const decoded = raw.frames.map(decodeFrame);

  // Detect pre-existing order before sorting, purely for the summary report.
  let reordered = false;
  for (let i = 1; i < decoded.length; i++) {
    if (decoded[i]!.ts < decoded[i - 1]!.ts) {
      reordered = true;
      break;
    }
  }

  // Stable sort by ts. (Array.prototype.sort is stable in modern engines, so
  // frames sharing a ts keep their original relative order.)
  const sorted = [...decoded].sort((a, b) => a.ts - b.ts);

  const frames: Frame[] = [];
  let droppedDuplicates = 0;
  for (const f of sorted) {
    const prev = frames[frames.length - 1];
    if (prev !== undefined && sameFrame(prev, f)) {
      droppedDuplicates++;
      continue;
    }
    frames.push(f);
  }

  return { frames, droppedDuplicates, reordered };
}
