/**
 * Wire types  = exactly what the recorder emits (untrusted, raw units).
 * Domain types = what the pipeline works in (SI-ish, decoded, trusted-after-repair).
 *
 * The boundary between them is `decode()`. The single most important thing that
 * happens there is the tyre-temperature decode: the recorder stores each corner
 * temperature as `(celsius * 10)` packed into an i16, so a wire value of `579`
 * means 57.9 C. We divide by 10 exactly once, at ingestion, so that no later
 * stage can ever see the raw deci-degree integer. See `TYRE_TEMP_SCALE`.
 */

// ---------------------------------------------------------------------------
// Wire types (raw JSON as streamed by racemake-agent). Do not compute on these.
// ---------------------------------------------------------------------------

/** Per-corner tyre temperatures as encoded on the wire: deci-degrees Celsius. */
export interface RawTyres {
  readonly fl: number;
  readonly fr: number;
  readonly rl: number;
  readonly rr: number;
}

/** A single telemetry frame exactly as it appears in stint_telemetry.json. */
export interface RawFrame {
  readonly ts: number; // ms since recording start
  readonly lap: number; // lap counter reported by the sim (UNTRUSTED)
  readonly pos: number; // normalized track position 0.0–1.0, wraps at s/f line
  readonly spd: number; // km/h
  readonly thr: number; // throttle 0–1
  readonly brk: number; // brake 0–1
  readonly str: number; // steering degrees, negative = left
  readonly gear: number; // -1..8
  readonly rpm: number;
  readonly tyres: RawTyres;
}

/** Top-level document. */
export interface RawStint {
  readonly schema: string;
  readonly recorder: { readonly name: string; readonly version: string };
  readonly session_id: string;
  readonly note: string;
  readonly frame_count: number;
  readonly frames: readonly RawFrame[];
}

// ---------------------------------------------------------------------------
// Domain types (decoded, worked-on internally).
// ---------------------------------------------------------------------------

/** Per-corner tyre temperatures in real degrees Celsius. */
export interface Tyres {
  readonly fl: number;
  readonly fr: number;
  readonly rl: number;
  readonly rr: number;
}

/**
 * A decoded frame. Numerically identical to RawFrame except `tyres` is now in
 * Celsius. `str` keeps its signed convention; most analysis uses |str|.
 */
export interface Frame {
  readonly ts: number;
  readonly lap: number;
  readonly pos: number;
  readonly spd: number;
  readonly thr: number;
  readonly brk: number;
  readonly str: number;
  readonly gear: number;
  readonly rpm: number;
  readonly tyres: Tyres;
}

/** The numeric per-frame channels the Hampel repair operates on. */
export type Channel = "pos" | "spd" | "thr" | "brk" | "str" | "rpm";
