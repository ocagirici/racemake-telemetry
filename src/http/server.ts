import { Hono } from "hono";
import type { StintAnalysis } from "../pipeline.ts";
import {
  summaryResponse,
  lapsResponse,
  cornersResponse,
  lossResponse,
  radioResponse,
} from "./responses.ts";

/**
 * The HTTP layer is a thin read-only view over one pre-computed StintAnalysis.
 * The file is loaded and processed once at startup (see index.ts) and handed in
 * here; no endpoint recomputes anything or touches the filesystem.
 */
export function createApp(analysis: StintAnalysis): Hono {
  const app = new Hono();

  app.get("/", (c) =>
    c.json({
      service: "racemake-telemetry",
      endpoints: ["/stint/summary", "/laps", "/corners", "/analysis/loss", "/radio"],
    }),
  );

  app.get("/stint/summary", (c) => c.json(summaryResponse(analysis)));
  app.get("/laps", (c) => c.json(lapsResponse(analysis)));
  app.get("/corners", (c) => c.json(cornersResponse(analysis)));
  app.get("/analysis/loss", (c) => c.json(lossResponse(analysis)));
  app.get("/radio", (c) => c.json(radioResponse(analysis)));

  return app;
}
