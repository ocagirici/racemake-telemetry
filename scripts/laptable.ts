import { decode } from "../src/decode.ts";
import { loadRawStint } from "../src/load.ts";
import { repair } from "../src/repair.ts";
import { segmentLaps } from "../src/segment.ts";

const raw = await loadRawStint();
const { frames } = decode(raw);
const { frames: fixed } = repair(frames);
const { segments, cleanLapIndices, lapTimeMedianMs, lapTimeMadMs } = segmentLaps(fixed);

const f3 = (ms: number | null) => (ms === null ? "     —  " : (ms / 1000).toFixed(3).padStart(8));
const pad = (s: string, n: number) => s.padEnd(n);

console.log("\nseg  lapField  kind          frames   startPos  endPos   cov cont pace   lapTime(s)  suspect  notes");
console.log("---  --------  ------------  ------   --------  ------   --- ---- ----   ----------  -------  -----");
for (const s of segments) {
  const t = s.tests;
  const b = (x: boolean) => (x ? " Y " : " . ");
  console.log(
    `${String(s.index).padStart(3)}  ${String(s.lapField).padStart(8)}  ${pad(s.kind, 12)}  ${String(
      s.frameCount,
    ).padStart(6)}   ${s.startPos.toFixed(4)}    ${s.endPos.toFixed(4)}  ${b(t.fullCoverage)} ${b(
      t.continuity,
    )} ${b(t.racingPace)}   ${f3(s.lapTimeMs)}   ${s.suspect ? "SUSPECT" : "   .   "}  ${s.notes.join("; ")}`,
  );
}
console.log(
  `\nclean racing laps: [${cleanLapIndices.join(", ")}]  (${cleanLapIndices.length} laps)`,
);
console.log(
  `lap-time median ${(lapTimeMedianMs / 1000).toFixed(3)} s, MAD ${(lapTimeMadMs / 1000).toFixed(3)} s`,
);
const best = segments
  .filter((s) => s.lapTimeMs !== null)
  .reduce((a, b) => (a.lapTimeMs! <= b.lapTimeMs! ? a : b));
const worst = segments
  .filter((s) => s.lapTimeMs !== null)
  .reduce((a, b) => (a.lapTimeMs! >= b.lapTimeMs! ? a : b));
console.log(
  `best = seg ${best.index} (lapField ${best.lapField}) ${(best.lapTimeMs! / 1000).toFixed(3)} s;  ` +
    `worst = seg ${worst.index} (lapField ${worst.lapField}) ${(worst.lapTimeMs! / 1000).toFixed(3)} s  ` +
    `(+${((worst.lapTimeMs! - best.lapTimeMs!) / 1000).toFixed(3)} s)`,
);
