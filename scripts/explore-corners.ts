import { decode } from "../src/decode.ts";
import { loadRawStint } from "../src/load.ts";
import { pearson, median, quantile } from "../src/math.ts";
import { repair } from "../src/repair.ts";
import { segmentLaps } from "../src/segment.ts";
import { buildTrackModel } from "../src/track.ts";

const raw = await loadRawStint();
const { frames } = decode(raw);
const { frames: fixed } = repair(frames);
const { segments, cleanLapIndices } = segmentLaps(fixed);
const tm = buildTrackModel(fixed, segments, cleanLapIndices);

console.log("track length:", tm.trackLength.toFixed(1), "m");
console.log("clean laps:", tm.laps.map((l) => l.lapField).join(", "));

// cross-lap steering correlation (validation target r >= 0.995)
console.log("\ncross-lap |steering| correlation:");
for (let a = 0; a < tm.laps.length; a++) {
  for (let b = a + 1; b < tm.laps.length; b++) {
    const r = pearson(tm.laps[a]!.absStr, tm.laps[b]!.absStr);
    console.log(`  lap ${tm.laps[a]!.lapField} vs ${tm.laps[b]!.lapField}: r = ${r.toFixed(4)}`);
  }
}

// per-bin median |steering| across clean laps
const N = tm.posGrid.length;
const medStr: number[] = [];
for (let i = 0; i < N; i++) {
  medStr.push(median(tm.laps.map((l) => l.absStr[i]!)));
}
console.log("\nmedian |steering| profile distribution (deg):");
for (const q of [0.1, 0.3, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1.0]) {
  console.log(`  p${(q * 100).toFixed(0).padStart(3)}: ${quantile(medStr, q).toFixed(2)}`);
}
// histogram to see bimodality
const maxV = Math.max(...medStr);
const bins = 20;
const hist = new Array(bins).fill(0);
for (const v of medStr) hist[Math.min(bins - 1, Math.floor((v / maxV) * bins))]++;
console.log("\nhistogram of median |steering| (bin width", (maxV / bins).toFixed(2), "deg):");
for (let i = 0; i < bins; i++) {
  const lo = ((i * maxV) / bins).toFixed(1).padStart(5);
  console.log(`  ${lo}: ${"#".repeat(Math.ceil(hist[i] / 5))} ${hist[i]}`);
}

// rough corner count: contiguous runs above a trial threshold
for (const th of [3, 5, 8]) {
  let runs = 0;
  let inC = false;
  for (const v of medStr) {
    if (v > th && !inC) {
      runs++;
      inC = true;
    } else if (v <= th) inC = false;
  }
  console.log(`trial threshold ${th} deg -> ${runs} above-threshold runs`);
}
