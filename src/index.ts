import { analyzeStintFromFile } from "./pipeline.ts";
import { createApp } from "./http/server.ts";

/**
 * Entry point: process the stint file ONCE at startup, then serve the read-only
 * analysis. Endpoints never recompute — they read the in-memory result.
 */
const PORT = Number(process.env.PORT ?? 3000);

const analysis = await analyzeStintFromFile();
const app = createApp(analysis);

console.log(
  `racemake-telemetry ready — ${analysis.decoded.frames.length} frames, ` +
    `${analysis.segmentation.cleanLapIndices.length} clean laps, ` +
    `${analysis.corners.corners.length} corners, track ${analysis.track.trackLength.toFixed(0)} m. ` +
    `radio via ${analysis.radio.source}.`,
);
console.log(`Listening on http://localhost:${PORT}`);

export default {
  port: PORT,
  fetch: app.fetch,
};
