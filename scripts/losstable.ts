import { analyzeStintFromFile } from "../src/pipeline.ts";

const a = await analyzeStintFromFile();
const { loss } = a;

console.log(
  `best: lap ${loss.best.lapField} (${(loss.best.lapTimeMs / 1000).toFixed(3)} s)   ` +
    `worst: lap ${loss.worst.lapField} (${(loss.worst.lapTimeMs / 1000).toFixed(3)} s)   ` +
    `total delta: +${(loss.totalDeltaMs / 1000).toFixed(3)} s`,
);

console.log("\nper-span time attribution (worst vs best):");
console.log("id     kind      entry(m) exit(m)   delta(ms)  conf");
console.log("----   --------  -------- -------   ---------  ----");
let sum = 0;
for (const at of loss.attributions) {
  sum += at.deltaMs;
  console.log(
    `${at.id.padEnd(6)} ${at.kind.padEnd(8)}  ${at.entryM.toFixed(0).padStart(7)} ${at.exitM
      .toFixed(0)
      .padStart(6)}   ${(at.deltaMs >= 0 ? "+" : "") + at.deltaMs.toFixed(0).padStart(7)}   ${at.confidence}`,
  );
}
console.log(`sum of spans: ${sum.toFixed(0)} ms (should equal total delta ${loss.totalDeltaMs.toFixed(0)} ms)`);

console.log(`\nbiggest-loss corner: ${loss.biggestLossCornerId}`);
console.log("\nworst-lap corner diagnostics vs best:");
for (const d of loss.cornerDiagnostics) {
  console.log(
    `${d.cornerId}: delta ${(d.deltaMs >= 0 ? "+" : "") + d.deltaMs.toFixed(0)}ms  ` +
      `brake best ${d.brakeAppliedBest ? fmtM(d.brakePointBestM) : "none"} worst ${d.brakeAppliedWorst ? fmtM(d.brakePointWorstM) : "none"}  ` +
      `apexSpd best ${d.minApexSpeedBest.toFixed(0)} worst ${d.minApexSpeedWorst.toFixed(0)} (${d.apexSpeedDelta.toFixed(0)})  ` +
      `wobble b/w ${d.steeringWobbleBest.toFixed(1)}/${d.steeringWobbleWorst.toFixed(1)} offset ${d.steeringLineOffsetWorst.toFixed(1)}  ` +
      `conf ${d.confidence}`,
  );
}

function fmtM(x: number | null, signed = false): string {
  if (x === null) return "—";
  return (signed && x >= 0 ? "+" : "") + x.toFixed(0) + "m";
}
