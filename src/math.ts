/**
 * Small, pure numeric helpers used across the pipeline. No telemetry knowledge
 * lives here — just statistics and interpolation. Kept separate so each can be
 * unit-tested in isolation and reasoned about independently.
 */

/** Median of a list. Returns NaN for an empty list (caller must guard). */
export function median(xs: readonly number[]): number {
  if (xs.length === 0) return NaN;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  // Non-null asserts are safe: mid and mid-1 are in-bounds for a non-empty list.
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/**
 * Median Absolute Deviation, scaled to be a consistent estimator of the standard
 * deviation for normal data (the 1.4826 factor). We use MAD rather than stdev
 * because a single 4000 km/h spike would inflate a stdev enough to hide itself;
 * MAD is immune to a minority of gross outliers, which is exactly the regime we
 * are trying to detect.
 */
export const MAD_TO_SIGMA = 1.4826;

export function mad(xs: readonly number[], center?: number): number {
  if (xs.length === 0) return NaN;
  const c = center ?? median(xs);
  const deviations = xs.map((x) => Math.abs(x - c));
  return median(deviations) * MAD_TO_SIGMA;
}

/**
 * Mean absolute deviation about a center, scaled to approximate sigma (the
 * 1.2533 = 1/0.7979 factor, since meanAD -> 0.7979*sigma for normal data).
 * Used only as a fallback scale when MAD "implodes" to zero — that happens when
 * more than half a window holds the identical value, which zeroes the median of
 * deviations even though a gross outlier is present. meanAD never implodes (it
 * averages rather than takes a median), so it rescues the degenerate case.
 */
export const MEANAD_TO_SIGMA = 1.2533;

export function meanAbsDev(xs: readonly number[], center: number): number {
  if (xs.length === 0) return NaN;
  let s = 0;
  for (const x of xs) s += Math.abs(x - center);
  return (s / xs.length) * MEANAD_TO_SIGMA;
}

/** Linear-interpolated quantile in [0,1]. q=0.5 equals median (up to interpolation). */
export function quantile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return NaN;
  if (xs.length === 1) return xs[0]!;
  const sorted = [...xs].sort((a, b) => a - b);
  const h = (sorted.length - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return sorted[lo]! + (h - lo) * (sorted[hi]! - sorted[lo]!);
}

/** Mean of a list (NaN for empty). */
export function mean(xs: readonly number[]): number {
  if (xs.length === 0) return NaN;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

/** Population variance about the list's own mean. */
export function variance(xs: readonly number[]): number {
  if (xs.length === 0) return NaN;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return s / xs.length;
}

/**
 * Pearson correlation between two equal-length series. Used to prove that two
 * laps' steering profiles are "the same shape" (r ~ 0.995) which is how we build
 * trust that a segment is a real lap and not a spin. Returns NaN if either series
 * is constant (undefined correlation).
 */
export function pearson(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return NaN;
  const ma = mean(a.slice(0, n));
  const mb = mean(b.slice(0, n));
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i]! - ma;
    const xb = b[i]! - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  const den = Math.sqrt(da * db);
  return den === 0 ? NaN : num / den;
}

/**
 * Linear interpolation of y at x, given strictly-increasing sample xs and
 * matching ys. Clamps to the endpoints outside the sampled range rather than
 * extrapolating (extrapolated telemetry is not defensible). Assumes xs sorted
 * ascending; O(n) scan is fine for our lap-length arrays.
 */
export function lerpAt(xs: readonly number[], ys: readonly number[], x: number): number {
  const n = xs.length;
  if (n === 0) return NaN;
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs[n - 1]!) return ys[n - 1]!;
  for (let i = 1; i < n; i++) {
    const x1 = xs[i]!;
    if (x <= x1) {
      const x0 = xs[i - 1]!;
      const y0 = ys[i - 1]!;
      const y1 = ys[i]!;
      const t = x1 === x0 ? 0 : (x - x0) / (x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  return ys[n - 1]!;
}

/** Clamp helper. */
export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}
