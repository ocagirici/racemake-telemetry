import { mkdir } from "node:fs/promises";
import { analyzeStintFromFile } from "../src/pipeline.ts";
import {
  summaryResponse,
  lapsResponse,
  cornersResponse,
  lossResponse,
  radioResponse,
} from "../src/http/responses.ts";

/**
 * Regenerate sample-output/*.json — the exact JSON each endpoint returns for the
 * bundled stint. Run with `bun run sample-output`.
 */
const a = await analyzeStintFromFile();
const outDir = new URL("../sample-output/", import.meta.url);
await mkdir(outDir, { recursive: true });

const files: Record<string, unknown> = {
  "stint-summary.json": summaryResponse(a),
  "laps.json": lapsResponse(a),
  "corners.json": cornersResponse(a),
  "analysis-loss.json": lossResponse(a),
  "radio.json": radioResponse(a),
};

for (const [name, body] of Object.entries(files)) {
  const path = new URL(name, outDir);
  await Bun.write(path, JSON.stringify(body, null, 2) + "\n");
  console.log(`wrote sample-output/${name}`);
}
