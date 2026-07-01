import { decode } from "./decode.ts";
import { repair } from "./repair.ts";
import { segmentLaps } from "./segment.ts";
import { buildTrackModel } from "./track.ts";
import { detectCorners } from "./corners.ts";
import { compareLaps } from "./compare.ts";
import { radioCall } from "./radio/index.ts";
import { loadRawStint } from "./load.ts";
import type { RawStint } from "./types.ts";
import type { DecodeResult } from "./decode.ts";
import type { RepairResult } from "./repair.ts";
import type { SegmentationResult } from "./segment.ts";
import type { TrackModel } from "./track.ts";
import type { CornerDetection } from "./corners.ts";
import type { LossAnalysis } from "./compare.ts";
import type { RadioResult } from "./radio/index.ts";

/**
 * The whole analysis, computed once. Each stage is a pure function of the
 * previous stage's output; this module is the only place they are chained. The
 * HTTP layer and the scripts both read this result — no endpoint recomputes.
 */
export interface StintAnalysis {
  readonly raw: RawStint;
  readonly decoded: DecodeResult;
  readonly repaired: RepairResult;
  readonly segmentation: SegmentationResult;
  readonly track: TrackModel;
  readonly corners: CornerDetection;
  readonly loss: LossAnalysis;
  readonly radio: RadioResult;
}

export async function analyzeStint(raw: RawStint): Promise<StintAnalysis> {
  const decoded = decode(raw);
  const repaired = repair(decoded.frames);
  const segmentation = segmentLaps(repaired.frames);
  const track = buildTrackModel(repaired.frames, segmentation.segments, segmentation.cleanLapIndices);
  const corners = detectCorners(track);
  // Map each recording gap to the lap (segment) it fell in and its pos interval,
  // so lap comparison can lower confidence only for gaps in the compared laps.
  const gapIntervals = repaired.gaps.map((g) => {
    const seg = segmentation.segments.find((s) => g.beforeIndex >= s.startIndex && g.beforeIndex <= s.endIndex);
    return {
      segmentIndex: seg ? seg.index : -1,
      startPos: repaired.frames[g.beforeIndex]!.pos,
      endPos: repaired.frames[g.afterIndex]!.pos,
    };
  });
  const loss = compareLaps(track, corners, gapIntervals);
  const radio = await radioCall(loss, corners);
  return { raw, decoded, repaired, segmentation, track, corners, loss, radio };
}

export async function analyzeStintFromFile(path?: string | URL): Promise<StintAnalysis> {
  const raw = await loadRawStint(path);
  return analyzeStint(raw);
}
