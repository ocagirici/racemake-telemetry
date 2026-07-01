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
A bin whose median |steering| exceeds this is unambiguously in a corner.
**Derivation:** the median-|steering| profile is sharply bimodal — straights
cluster at ≤ 0.30° (p50) and corners peak in the tens of degrees (up to 118°).
The detected corner **count is invariant (7) for any enter threshold in [3, 8]°**
(measured), so 8 sits at the safe top of that empty gap. **Breaks if moved:**
past the smallest corner's peak it drops that corner; toward 1° it lets
straight-line jitter register as corners.

### `CORNER_EXIT_DEG = 2`
The corner's angular-extent boundary (hysteresis low): entry is where the median
steering ramps past this before the apex, exit where it releases below it after.
**Derivation:** straights sit at ≤ ~1°, so 2° is clear of straight noise yet low
enough to capture turn-in and unwind. **Breaks if moved:** below ~0.5° it absorbs
straight jitter into the corner extent; above ~5° it clips entry/exit ramps.

### `THROTTLE_REAPPLIED = 0.8`
Exit additionally requires throttle genuinely back on power. **Derivation:**
throttle is effectively bimodal (coast/brake near 0, on-power near 1); 0.8 means
"back to power" rather than still trailing/modulating. **Breaks if moved:** lower
declares exit while the driver is still feathering; higher pushes exit past the
true corner end.

### `MERGE_GAP_BINS = 10`
Corners separated by fewer than this many bins are merged into one complex.
**Derivation:** 10 bins ≈ 42 m at 4.2 m/bin — shorter than the shortest real
straight between two distinct corners on this track. **Breaks if moved:** larger
merges genuinely separate corners; smaller splits one long corner into two.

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

---

## Lap comparison (`src/compare.ts`)

### `BRAKE_ON_THRESHOLD = 0.1`
A lap is "braking" once brake exceeds this (brief-specified). **Derivation:**
above pedal-rest/sensor noise, well below a real application. **Breaks if
moved:** higher misses a light brush of the brakes; lower triggers on noise.

### `BRAKE_LOOKBACK_BINS = 25`
How far before the apex we search for the brake-application point (~105 m).
**Derivation:** a braking zone starts within ~100 m of a corner; 25 bins covers
the approach without reaching back into the previous corner (straights here are
longer than that). **Breaks if moved:** larger can pick up braking for the
previous corner; smaller can miss an early brake point.

### `APEX_ZONE_BINS = 8`
"Minimum apex speed" is taken over apex ± 8 bins (~34 m) — the slowest part of
the corner, not the whole entry→exit span. **Derivation:** wide enough to contain
the true speed minimum, narrow enough not to include entry/exit speed. **Breaks
if moved:** larger pulls in faster entry/exit speed; smaller can miss the actual
minimum if the apex bin is slightly off.

`THROTTLE_REAPPLIED = 0.8` here matches the corner-exit definition (same
reasoning).

The per-span delta attribution is anchored so the pieces sum to the lap-time
delta exactly: the pos grid stops at the last bin centre (~pos 0.9995), a sliver
short of the s/f line where lap time is actually measured, so the final span's
endpoint uses the true lap-time delta and absorbs that sliver.

---

## Radio grounding (`src/radio/grounding.ts`)

### `NUMBER_TOLERANCE = 0.5`
How close a number spoken in the radio call must be to a value in the computed
findings to count as grounded. **Derivation:** the findings are already rounded
to presentation precision, so the only slack needed is float noise; 0.5 absorbs
that while still rejecting a genuinely different figure (e.g. 180 vs 177 km/h).
**Breaks if moved:** widening it lets wrong numbers pass as "close enough", which
defeats the whole point of the grounding validator.
