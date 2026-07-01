import type { RawStint } from "./types.ts";

/** Absolute-ish default: the stint file lives in the project root. */
export const DEFAULT_STINT_PATH = new URL("../stint_telemetry.json", import.meta.url);

/**
 * Read and JSON-parse the raw stint document. Kept deliberately tiny and free of
 * any domain logic — the only I/O boundary in the codebase. Uses Bun's file API.
 */
export async function loadRawStint(path: string | URL = DEFAULT_STINT_PATH): Promise<RawStint> {
  const text = await Bun.file(path).text();
  return JSON.parse(text) as RawStint;
}
