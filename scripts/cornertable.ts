import { decode } from "../src/decode.ts";
import { detectCorners } from "../src/corners.ts";
import { loadRawStint } from "../src/load.ts";
import { repair } from "../src/repair.ts";
import { segmentLaps } from "../src/segment.ts";
import { buildTrackModel } from "../src/track.ts";

const raw = await loadRawStint();
const { frames } = decode(raw);
const { frames: fixed } = repair(frames);
const { segments, cleanLapIndices } = segmentLaps(fixed);
const tm = buildTrackModel(fixed, segments, cleanLapIndices);
const cd = detectCorners(tm);

console.log(`track length ${tm.trackLength.toFixed(0)} m,  ${cd.corners.length} corners\n`);
console.log(
  "id   entryPos apexPos exitPos   entry(m) apex(m) exit(m)  len(m)  apexStr  minSpd(km/h)  brake?",
);
console.log(
  "--   -------- ------- -------   -------- ------- -------  ------  -------  ------------  ------",
);
for (const c of cd.corners) {
  // brake usage across the corner (median profile), for the zero-brake check
  const eb = c.entryBin;
  const xb = c.exitBin;
  let peakBrk = 0;
  for (let k = eb; k <= xb; k++) peakBrk = Math.max(peakBrk, tm.laps[0]!.brk[k]!); // lap0 sample
  console.log(
    `${c.id.padEnd(4)} ${c.entryPos.toFixed(3).padStart(7)} ${c.apexPos.toFixed(3).padStart(7)} ${c.exitPos
      .toFixed(3)
      .padStart(7)}   ${c.entryM.toFixed(0).padStart(7)} ${c.apexM.toFixed(0).padStart(6)} ${c.exitM
      .toFixed(0)
      .padStart(6)}  ${c.lengthM.toFixed(0).padStart(5)}  ${c.apexSteeringDeg.toFixed(1).padStart(6)}  ${c.minMedianSpeed
      .toFixed(0)
      .padStart(11)}   ${(peakBrk * 100).toFixed(0).padStart(4)}%`,
  );
}
console.log(
  `\nper-lap agreement: ${(cd.perLapAgreement * 100).toFixed(1)}%  (per-lap corner counts: [${cd.perLapCornerCounts.join(
    ", ",
  )}])`,
);

// median-brake peak per corner (across clean laps) — proves brake-independence
console.log("\nbrake profile per corner (median across clean laps):");
for (const c of cd.corners) {
  const brks: number[] = [];
  for (let k = c.entryBin; k <= c.exitBin; k++) {
    const vals = tm.laps.map((l) => l.brk[k]!).sort((a, b) => a - b);
    brks.push(vals[vals.length >> 1]!);
  }
  const peak = Math.max(...brks);
  console.log(`  ${c.id}: peak median brake ${(peak * 100).toFixed(0)}%  (apex pos ${c.apexPos.toFixed(3)})`);
}
