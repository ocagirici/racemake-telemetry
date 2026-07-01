# DECISIONS — every constant, and why it has the value it has

Each threshold below is stated as: **value → how it was derived from this stint's
data → what breaks if it moves.** The derivations were measured before the
constants were fixed (see the exploratory scripts under `scripts/`); the pipeline
then reproduced every known property of the stream, which is the check that these
numbers are right rather than merely convenient.

Constants live next to the code that uses them (one `export const` per value with
the same reasoning inline). This file is the index.

---

## Ingestion

### `TYRE_TEMP_SCALE = 10` — `src/decode.ts`
The recorder encodes each tyre temperature as `(celsius * 10)` packed into an
i16, so a wire value of `579` means 57.9 °C. **Derivation:** raw tyre values sit
in the 536–1178 band across the whole stint, which is physically absurd as
Celsius (tyres live ~50–120 °C) but exactly right as deci-degrees. **Breaks if
moved:** any other divisor puts every downstream temperature and every
"tyres hot/cold" statement off by that factor. It is deliberately the very first
transform so nothing computes on the raw integer.

---

## Robust statistics

### `MAD_TO_SIGMA = 1.4826` — `src/math.ts`
Standard scaling that makes the Median Absolute Deviation a consistent estimator
of σ for normal data. We use MAD, not standard deviation, because a single
4000 km/h spike inflates a stdev enough to hide itself; MAD is immune to a
minority of gross outliers. **Breaks if moved:** the k·MAD threshold would be
mis-calibrated in σ units.

### `MEANAD_TO_SIGMA = 1.2533` — `src/math.ts`
Scales mean-absolute-deviation to σ (`1/0.7979`). Used only as a **fallback
scale when MAD implodes to 0** — MAD hits zero when more than half a window holds
one identical value, which can happen even with a gross outlier present. meanAD
never implodes. **Breaks if moved:** the fallback path's k units drift from σ.

---

## Repair (`src/repair.ts`)

### `HAMPEL_RADIUS = 3` (window = 7 frames)
2·R+1 = 7 samples ≈ 0.4 s at the 55 ms median cadence. **Derivation:** long
enough that a single outlier can't move the window median (7 samples survive 1
bad point), short enough that the car's state (straight vs corner) barely changes
across it. **Breaks if moved:** R = 1 lets one outlier be a third of the window;
R > 5 starts blending distinct corners into one window.

### `HAMPEL_K = 5`
Outlier threshold in MADs. **Derivation:** measured separation on this stint —
normal frame-to-frame variation stays under ~3 MAD, the pos back-jump sits at
**8.5 MAD**, the speed spike at **~12 700 MAD**. k = 5 lands in the empty gap
between the normal and anomalous populations. **Breaks if moved:** raising k past
8.5 misses the pos back-jump; lowering toward 3 risks clipping legitimate
sharp-but-real transitions (those are also protected by the return-to-trend
guard).

### `MATERIALITY_M = 10`
A flagged excursion must also exceed M × the channel's normal per-frame step
(`median |Δchannel|`). **Derivation:** a pure k·MAD test has no sense of
magnitude and flags sub-percent sensor noise on ultra-smooth channels (rpm barely
moves between shifts). Measured materiality: genuine corruptions sit at 28.6×
(pos back-jump), 1138× (a garbage 64510 rpm reading) and 6276× (the speed spike)
the typical step; minor rpm noise sits at ~1.1×. M = 10 is in the wide empty gap.
**Breaks if moved:** above ~28 it misses the pos back-jump; below ~2 it re-admits
rpm noise (30 spurious repairs on this stint).

### `GAP_MS = 1000`
A frame interval longer than this is a recording gap, not a sample.
**Derivation:** median cadence is 55 ms and the worst legitimate jitter is
~0.5 s; the one real gap is 2.67 s. 1000 ms sits well above jitter and below the
gap. **Breaks if moved:** below ~600 ms, ordinary jitter would be mis-classified
as gaps; above 2.6 s, the real gap would be interpolated across (forbidden).

### `REPAIR_CHANNELS = [pos, spd, str, rpm]`
The continuous physical-state channels where a robust median/MAD is meaningful.
**Derivation:** `thr`/`brk` are bounded control inputs that legitimately step
between 0 and 1 within one frame (Hampel would erase real driver actions);
`gear` is discrete/ordinal. **Breaks if moved:** including thr/brk would "repair"
real inputs; excluding pos or spd would miss the two graded anomalies.

### `SANE_DPOS_MIN = 1e-4`, `SANE_DPOS_MAX = 0.01`
The dpos band used when estimating implied track length (speed cross-check).
**Derivation:** the body of the dpos distribution is [0.0001, 0.0014] (p01–p99);
below 1e-4 the car is essentially stopped and `spd/dpos` is numerically unstable;
above 0.01 you are across a wrap (dpos ≈ −1) or a gap (dpos ≈ 0.045). Both bounds
sit outside the real data with margin. **Breaks if moved:** tightening excludes
valid frames and thins the median; loosening lets wraps/gaps poison the estimate.

### `SPD_CROSS_FACTOR = 1.0`
Relative speed disagreement `(spd − impliedSpeed)/impliedSpeed` that counts as
"wild". **Derivation:** normal frames stay within [−0.18, +0.26] (p01–p99); the
spike is +14.7. 1.0 (speed more than double what position implies) sits in the
wide empty gap. **Breaks if moved:** down toward 0.3 it flags honest sensor and
pos-quantization scatter; a corrupt speed is attributed to `spd` only when spd —
not pos — is the locally discontinuous channel, so this only ever adds a
corroborating citation here.

---

## Segmentation (`src/segment.ts`)

### `WRAP_DP_THRESHOLD = -0.5`
A lap boundary is a backward jump in pos below this. **Derivation:** observed dp
clusters tightly at ~+0.0007 (normal advance) and ~−1.0 (the wrap), with nothing
between; any threshold in that gap is equivalent. −0.5 is the midpoint, maximally
robust to either cluster drifting. **Breaks if moved:** only if it left (−1, 0),
which the data never approaches.

### `COVERAGE_EPS = 0.01`
Full-coverage test: first pos < ε and last pos > 1 − ε. **Derivation:** a real
lap's first/last sample lands within a frame or two of the s/f line (dpos
0.0007), well under 0.01, while the out-lap starts at pos 0.40 and the in-lap
ends at 0.42 — an order of magnitude outside 0.01. **Breaks if moved:** below
~0.005, an honest lap whose first frame lands slightly late would fail coverage.

### `CONTINUITY_EPS = 0.01`
Largest backward pos step treated as jitter rather than a real discontinuity.
**Derivation:** normal advance is +0.0007; the one real back-jump was −0.02.
0.01 sits between them. After repair no backward steps remain on a clean lap, so
this mainly catches spins. **Breaks if moved:** larger would let a real spin pass
as continuous; smaller would flag ordinary jitter.

### `PACE_WINDOW_MS = 2000`, `PACE_MIN_SPEED = 30`
Racing-pace test: no 2 s window may average below 30 km/h. **Derivation:** a car
at racing pace never crawls for two continuous seconds; an in-lap braking to a
stop, or a mid-lap spin, does. 30 km/h is far below the slowest cornering speed
seen here (~100+ km/h) yet above a pit crawl. **Breaks if moved:** a longer
window smooths over a brief stop; a much higher speed floor would fail slow
corners; a much lower one would pass an in-lap that idles.

### `LAPTIME_SUSPECT_MAD = 3`
A complete lap whose time is more than 3 MAD from the field median is "complete
but suspect" (reported, not dropped). **Derivation:** 3 MAD is the standard
robust-outlier bound; on this stint the worst lap is only 0.9 MAD off, so all
four laps are mutually consistent and none is flagged. **Breaks if moved:** below
~2 it would flag normal lap-to-lap variation; above ~5 a genuinely bad lap would
slip through unflagged.

---

## Track model (`src/track.ts`)

### `BIN_COUNT = 1000`
Position bins for resampling. **Derivation:** 1000 bins over a ~4.2 km track is
~4.2 m/bin — finer than any corner feature (tens of metres) and about the raw
sample spacing (~3 m at 200 km/h & 55 ms), so resampling neither invents nor
discards detail. **Breaks if moved:** many more bins leaves gaps between raw
samples that interpolation must bridge (noisier per-bin medians); many fewer
smears corners together.

Track length itself is not a constant — it is the **median of
`(spd/3.6)·dt/dpos`** over sane frames, which comes out at 4192 m (the brief's
~4.2 km target).

---

## Corner detection (`src/corners.ts`)

### `CORNER_ENTER_DEG = 8`
A bin whose median |steering| exceeds this is unambiguously in a corner's core.
**Derivation:** the detected corner count is **invariant (7) for any enter
threshold in ≈ [1, 34]°** (swept on the real median profile). The **lower bound
is the straight-noise ceiling** (straights sit at ≤ ~1°, profile p50 = 0.30°) and
the **upper bound is the smallest corner's peak** — T2 tops out at 34.3°, so at
35° the count drops to 6. 8° is simply a point comfortably inside that band.
Note this is **not an "empty gap"**: ~44 profile bins fall between 3 and 8°; the
count is invariant there because those bins lie on the entry/exit *ramps* of
corners already detected via their cores, not because the region is empty. The
invariance is turned into a test (`tests/corners.test.ts` sweeps enter over the
band on a synthetic profile). **Breaks if moved:** past 34.3° it drops T2; toward
1° it lets straight-line jitter register as corners.

### `CORNER_EXIT_DEG = 2`
The corner's angular-extent boundary (hysteresis low): entry is where the median
steering ramps past this before the apex, exit where it releases below it after.
**Derivation:** the corner count is invariant across the whole **[0.5, 5]°** sweep
(measured); straights sit at ≤ ~1°, so 2° is clear of straight noise yet low
enough to capture turn-in and unwind. Also swept as a test. **Breaks if moved:**
below ~0.5° it absorbs straight jitter into the corner extent; above ~5° it clips
entry/exit ramps (extent, not count).

### `THROTTLE_REAPPLIED = 0.8`
Exit additionally requires throttle genuinely back on power. **Derivation:**
throttle is effectively bimodal (coast/brake near 0, on-power near 1); 0.8 means
"back to power" rather than still trailing/modulating. **Breaks if moved:** lower
declares exit while the driver is still feathering; higher pushes exit past the
true corner end.

### `EXIT_THROTTLE_MAX_BINS = 40`
Cap on how far past the steering-release point the exit search waits for throttle
to come back on power. **Derivation:** without a cap, a stint where median
throttle never reaches 0.8 after a corner (wet, or fuel-save lift-and-coast)
would walk the exit silently to the end of the array — a wrong answer, not just
undefined. On *this* stint throttle returns to power within **0 bins** of steering
release on every one of the 7 corners, so "a multiple of the observed
release-to-power distance" degenerates to 0; the cap is therefore sized by
geometry instead — 40 bins ≈ 168 m is far longer than any plausible lift-and-coast
throttle return (tens of metres) yet well under the ~340 m straights, so a runaway
search is caught long before it swallows the next straight. Beyond the cap the
corner exits on steering release alone and is flagged `exitLowConfidence: true`
(tested with a synthetic profile whose throttle stays at 0.5). **Breaks if moved:**
much smaller could truncate a genuinely long corner; much larger approaches the
unbounded failure.

### `MERGE_GAP_BINS = 10`
Corners separated by fewer than this many bins are merged into one complex.
**Derivation:** corner count is invariant across the **[2, 40]** bin sweep
(measured; it drops only at 59, where the two closest corners fuse). 10 bins
≈ 42 m at 4.2 m/bin — shorter than the shortest real straight between two distinct
corners on this track, well inside the invariant band. Swept as a test. **Breaks
if moved:** larger (≳ the shortest straight) merges genuinely separate corners;
smaller splits one long corner into two.

### `MIN_SEGMENT_BINS = 5`
A corner must span ≥ 5 bins (~21 m). **Derivation:** anything shorter is a
steering twitch, not a corner. **Breaks if moved:** larger discards short real
corners; smaller admits noise blips.

### `APEX_MATCH_BINS = 5`
Two corners "agree" across laps if their apexes land within 5 bins (~21 m). Used
only for the per-lap robustness metric, not detection. **Derivation:** apex jitter
between laps is a few bins; 5 tolerates it without matching a different corner.
**Breaks if moved:** larger inflates agreement; smaller understates it.

**Apex = pos of peak median |steering|** — geometric, explicitly NOT the speed
minimum. Using min speed would define the corner by the driver's own line and
then grade him against it; steering peak is a property of the track.

**`exitBin` / `exitPos` definition.** Exit lands on the **first bin of the
following straight** that is both off-steering (< `CORNER_EXIT_DEG`) and back on
power (≥ `THROTTLE_REAPPLIED`) — i.e. one bin past the corner proper, the
"corner's over, car is driving away" boundary rather than the last bin the driver
is still turning. This is documented on the `Corner` interface so `exitPos` is
unambiguous downstream.

### `ROTATION_SMOOTH_BINS = 5` (track circularity)
The pos grid is a **circle**, but the span detector works on a linear array: a
corner sitting on the start/finish line would be split in two (entry extension
stops at bin 0, exit extension at bin N−1). We therefore rotate the profile so
index 0 sits at the **global minimum of a lightly-smoothed median |steering|** —
guaranteed to be on a straight — run detection linearly, then map every bin index
back mod N (corner length is taken from the contiguous *rotated* span so a
wrapping corner still measures correctly). `ROTATION_SMOOTH_BINS = 5` is the
moving-average half-window used only to keep a lucky single low bin inside a
corner from being chosen as the anchor; any straight is a valid anchor, so the
exact value barely matters. **Verification on this stint:** the s/f line is
mid-straight — bins 0–2 read [0.35, 0.28, 0.27]° and bins 997–999 read
[0.23, 0.17, 0.20]°, and the smoothed global minimum is bin 816 (pos 0.816,
0.13°) — so no corner crosses bin 0 and the rotation is a **no-op here** (the
corner table is byte-identical with and without it). It exists so detection
generalises to a track whose s/f line lands inside a corner; a unit test builds a
synthetic corner spanning the wrap and asserts it comes out as one corner with
`entryBin > exitBin`.

**On `medianLatProxy` (the v²·|steering| secondary signal).** It is computed and
reported per corner as context, but is **not used in detection**. The median
|steering| profile alone was sufficient — the clean laps' steering profiles
repeat at r ≈ 0.995, which is what licenses treating their per-bin median as
ground truth — so adding the lateral-acceleration proxy to the detection logic
would have been complexity without a decision riding on it. It is surfaced only
as a secondary/plausibility signal.

---

## Lap comparison (`src/compare.ts`)

### `BRAKE_ON_THRESHOLD = 0.1`
A lap is "braking" once brake exceeds this (brief-specified). **Derivation:**
above pedal-rest/sensor noise, well below a real application. **Breaks if
moved:** higher misses a light brush of the brakes; lower triggers on noise.

**Brake-application point — backward walk, no fixed lookback.** From the apex we
walk backward through the contiguous run of `brk > BRAKE_ON_THRESHOLD` to its
start, bounded by the previous corner's exit. This finds the true application
point even when braking starts earlier than any fixed window would, and it
removes a constant (`BRAKE_LOOKBACK_BINS`) that would otherwise need defending.
Whether each lap braked at all is reported as `brakeApplied{Best,Worst}` booleans
so the headline case on this stint — **worst braked into T2 where best stayed off
the brakes entirely** — is a first-class finding rather than a `null` metric
delta (the radio generator prefers it when it occurs).

### `APEX_ZONE_BINS = 8`
"Minimum apex speed" is taken over apex ± 8 bins (~34 m) — the slowest part of
the corner, not the whole entry→exit span. **Derivation:** wide enough to contain
the true speed minimum, narrow enough not to include entry/exit speed. **Breaks
if moved:** larger pulls in faster entry/exit speed; smaller can miss the actual
minimum if the apex bin is slightly off.

`THROTTLE_REAPPLIED = 0.8` here matches the corner-exit definition (same
reasoning).

**Attribution frame + reconciliation.** Detection can emit a corner that
straddles the s/f line (`entryBin > exitBin`), so tiling and attribution run in
the **same rotated frame** detection uses (index 0 on a straight — see
`CornerDetection.rotation`), where every corner is a contiguous `[entry..exit]`
run; bins/positions are mapped back mod N for reporting (a straight crossing the
s/f line then reports `entryPos > exitPos`, correctly). The cumulative delta is
**re-based to the rotation anchor** (each lap's time re-expressed as "time since
passing the anchor", a clean 0..lapTime ramp) rather than merely re-indexed:
each lap's `t` is cumulative time from its own s/f crossing, so D = worst − best
has a step at the s/f line, and only re-basing moves that step onto the anchor
straight (= a tiling boundary) so the s/f-crossing span reconciles instead of
reporting garbage. For any span not containing the s/f line this is identical to
the naive original-frame delta. The pieces telescope to the lap-time delta
exactly; the final span absorbs the sliver between the last bin centre
(~pos 0.9995) and the anchor (both on the same straight). A unit test pushes a
wrapped corner through and asserts the tiling covers all N bins exactly once and
reconciles.

**Gap confidence — per-lap intervals, not global points.** A finding is marked
low-confidence only when a recording gap **belonging to the best or worst lap**
(not some other lap) overlaps its span, and a gap is treated as an **interval**
`[startPos, endPos]` (the 2.67 s gap spans ~0.044 of track length), so overlap —
not point containment — is the test. On this stint the compared laps (2 and 3)
have no gaps — the only gap is in lap 1 — so **every attribution and diagnostic
is `high` confidence**, now for the correct reason (verified in
`sample-output/analysis-loss.json`).

**Steering vs the median line — wobble and offset are separate.** The variance of
a lap's steering residual about *its own mean* measures **wobble** (an untidy,
noisy line); it reads ~0 for a line that is consistently wider or tighter than the
median. So we also report the **mean residual** (`steeringLineOffset`) —
**line choice**. On this stint the worst lap at T2 shows both: wobble 43 and a
+7.3° offset (a wider, messier line through the corner).

**Degenerate single-lap case.** `best`/`worst` come from reducing the clean laps;
with only one clean lap `best === worst`, `totalDeltaMs = 0`, every delta is 0,
and `biggestLossCornerId` stays `null` (nothing was lost) — a valid trivial
result, not a crash.

---

## Radio grounding (`src/radio/grounding.ts`)

### `NUMBER_TOLERANCE = 1e-9`
A number spoken in the radio call must match a findings value **exactly** to be
grounded (1e-9 absorbs only float representation). **Derivation:** the findings
are pre-rounded to presentation precision and the LLM is handed exactly those
values, so there is no legitimate rounding slack. A wider tolerance is actively
harmful: with small allowed integers present (lap fields 2/3, a corner ordinal),
a 0.5 tolerance would falsely ground "3.4 tenths" (|3.4 − 3| ≤ 0.5) — a fabricated
figure passing as real (regression-tested). **Breaks if moved:** widening it
re-opens exactly that hole.

### Spelled-out numbers are rejected
Numbers written as words ("four tenths at turn five") contain no digits and no
`T`-token, so they bypass the numeric/corner regexes and would otherwise validate
as grounded — the system prompt asking for digits is a request, the validator is
the guarantee. So a conservative word-number blacklist (`one`..`ninety`,
`hundred`, `half`, `couple`, singular `tenth`) rejects to the template fallback on
any match. A false rejection is free because the template is always correct; the
unit "tenths" (plural) is deliberately not matched.

### Known limitation — grounding checks existence, not units
The validator confirms every number **exists** in the findings, not that it is
used in the right **unit**: an LLM output of "177 metres" would pass because 177
is a findings value (a speed). Catching unit misuse needs NLP (associating each
number with the quantity it modifies) and is deliberately out of scope. The
mitigations are the tightly-constrained system prompt (which tells the model
exactly what each figure is) and the fact that the template — never the LLM — is
the default and the fallback, so a mis-unit only ever survives on the opt-in LLM
path.

### Polish model — `claude-haiku-4-5`, `temperature: 0`, 10 s timeout
The optional LLM rephrase runs on **claude-haiku-4-5** (`src/radio/llm.ts`).
Rephrasing a validated findings JSON into one sentence is trivial, and we want
`temperature: 0` for determinism — which the Opus 4.7/4.8 / Sonnet 5 / Fable 5
family rejects with a 400 (sampling params removed). Correctness is
model-independent regardless (the grounding validator gates every output), so a
small deterministic model is the right fit. A 10 s request timeout keeps a stuck
API call from hanging an endpoint; on timeout or any error the template is used.
