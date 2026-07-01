import { decode } from "../src/decode.ts";
import { loadRawStint } from "../src/load.ts";
import { repair } from "../src/repair.ts";

const raw = await loadRawStint();
const { frames, droppedDuplicates, reordered } = decode(raw);
const { repairs, gaps, provisionalTrackLength } = repair(frames);

console.log(`frames: ${frames.length}  droppedDuplicates: ${droppedDuplicates}  reordered: ${reordered}`);
console.log(`provisional track length: ${provisionalTrackLength.toFixed(1)} m`);
console.log(`\ngaps (${gaps.length}):`);
for (const g of gaps) {
  console.log(
    `  idx ${g.beforeIndex}->${g.afterIndex}  ${(g.durationMs / 1000).toFixed(3)} s  at pos ${g.atPos.toFixed(4)}  (ts ${g.fromTs}..${g.toTs})`,
  );
}
console.log(`\nrepairs (${repairs.length}):`);
for (const r of repairs) {
  console.log(
    `  frame ${r.index}  lap ${r.lap}  pos ${r.pos.toFixed(4)}  ${r.channel}: ${r.rawValue} -> ${r.repairedValue.toFixed(3)}  [${r.detectors.join(", ")}]`,
  );
}
