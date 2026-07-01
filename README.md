# racemake-telemetry

A small **Bun + Hono + TypeScript** service that ingests a raw racing-telemetry
stint and produces a race engineer's analysis: what got repaired and why, where
the laps are, where the corners are, where the time went, and a grounded radio
call for the driver.

The core is a pipeline of **pure, unit-tested functions**; the HTTP layer is a
thin read-only view over one result computed once at startup. Every threshold in
the pipeline is derived from the data and documented in [`DECISIONS.md`](./DECISIONS.md).

---

## Run it

```bash
bun install
bun start            # loads stint_telemetry.json, processes once, serves on :3000
# or: bun run dev    # same, with --watch
```

On boot it prints a one-line summary and starts serving:

```
racemake-telemetry ready — 7195 frames, 4 clean laps, 7 corners, track 4192 m. radio via template.
Listening on http://localhost:3000
```

Tests, type-check, and the CLI sanity tables:

```bash
bun test             # 37 tests: decode, Hampel repair, segmentation, corners, delta attribution, grounding
bun run typecheck    # tsc --noEmit, strict, no `any`
bun run laptable     # prints the lap table
bun run cornertable  # prints the corner table
bun run sample-output  # regenerates sample-output/*.json
```

The pipeline stages: **decode → repair → segmentLaps → trackModel →
detectCorners → compareLaps → radioCall** (`src/pipeline.ts`). Each stage is a
pure function of the previous stage's output.

---

## HTTP API

Loaded once at startup; every endpoint reads the in-memory result. Full responses
for this stint are checked in under [`sample-output/`](./sample-output/).

| Endpoint | Returns |
|---|---|
| `GET /stint/summary` | frame stats, gaps, every repair with its reason, track length, lap count |
| `GET /laps` | every segment with classification + the three test results; times for real laps |
| `GET /corners` | corner list with entry/apex/exit (pos and metres) + per-lap agreement |
| `GET /analysis/loss` | worst lap, per-corner/per-straight deltas vs best, diagnostics with confidence |
| `GET /radio` | the radio call, the findings it was built from, the grounding result |

### `GET /stint/summary` (real output, abridged)

```jsonc
{
  "frames": { "count": 7195, "droppedDuplicates": 0, "durationSeconds": 409.117,
              "medianIntervalMs": 55, "minIntervalMs": 25, "maxIntervalMs": 2672 },
  "gaps": [ { "beforeIndex": 1656, "durationSeconds": 2.672, "atPos": 0.501 } ],
  "repairs": [
    { "index": 3523, "channel": "spd", "rawValue": 4021.4, "repairedValue": 255.754,
      "detectors": ["hampel", "spd-vs-position"],
      "reason": "spd 4021.4 -> 255.754 (isolated single-frame outlier, corroborated by spd-vs-position physics)" },
    { "index": 3523, "channel": "rpm", "rawValue": 64510, "repairedValue": 8725.595, "detectors": ["hampel"] },
    { "index": 5731, "channel": "pos", "rawValue": 0.6393, "repairedValue": 0.66, "detectors": ["hampel"] }
  ],
  "trackLengthM": 4192,
  "laps": { "segmentsTotal": 6, "cleanRacingLaps": 4, "cleanLapFields": [1, 2, 3, 4] }
}
```

Three repairs, all genuine: the 4021 km/h speed spike (caught by two independent
detectors), the garbage 64510 rpm on the **same frame** (a corrupted packet), and
the pos back-jump. One recording gap, on the straight at pos 0.50.

### `GET /laps` (real output, abridged)

```
seg  kind         lapField  cov cont pace   lapTime(s)   notes
 0   out-lap        0         .   Y   Y        —
 1   racing-lap     1         Y   Y   Y      73.789       recording gap falls within this segment
 2   racing-lap     2         Y   Y   Y      73.518
 3   racing-lap     3         Y   Y   Y      74.069
 4   racing-lap     4         Y   Y   Y      73.590
 5   in-lap         5         .   Y   .        —
```

Four clean racing laps; a partial out-lap (starts pos 0.40, fails coverage) and a
partial in-lap (ends pos 0.42 in a full stop, fails coverage and pace).

### `GET /corners` (real output, abridged)

```
id  entryPos apexPos exitPos  apexStr°  minSpd   brake(median)   | 7 corners, per-lap agreement 100%
T1   0.043   0.076   0.109     95.2°    118      85%
T2   0.180   0.206   0.231     34.3°    213       1%   ← zero-brake corner, still detected
T5   0.577   0.600   0.625     39.9°    188      21%   ← light-brake corner
```

### `GET /analysis/loss` → `GET /radio` (real output)

The worst lap (lap 3) lost **0.551 s** to the best (lap 2); **0.440 s of it is at
T2** — apex speed 214→177 km/h, steering variance 0.02→43 (a messy line). The
radio call composes strictly from those computed numbers:

> "Lap 3: 5.5 tenths off your best, and 4.4 of that is right at T2, around 860
> metres in. You're 37 k-p-h slower at the apex there — 177 against 214 on your
> best lap. Clean up T2 and the lap comes back to you."

---

## Methodology

### The recorder finding — tyre temps are deci-degrees
The recorder encodes each tyre temperature as `(celsius * 10)` in an i16, so wire
`579` means **57.9 °C**. Raw values sit in the 536–1178 band all stint — absurd
as Celsius, exact as deci-degrees. We divide by 10 **once, at the ingestion
boundary** (`decode()`), so no later stage can compute on the raw integer. See
`TYRE_TEMP_SCALE`.

### Data is untrusted; trust is constructed, not assumed
The `lap` field is explicitly untrusted, and any channel can carry a corrupted
frame. Rather than trust the stream, the pipeline **builds** trust from three
independent kinds of evidence:

- **Cross-lap repetition.** Corners are detected on the per-bin *median across
  clean laps* of |steering|; a feature has to appear in lap after lap to count.
  The clean laps' steering profiles correlate at r ≥ 0.9955 — that repeatability
  is what licenses treating the median as ground truth. Corner detection is then
  re-run on each lap alone and the agreement reported (100% here).
- **Cross-channel physics.** Speed is cross-validated against
  `d(pos)/dt × trackLength`. When measured speed and position-implied speed
  disagree wildly *and* speed is the locally discontinuous channel, speed is the
  corrupt one — a second, independent reason to repair the 4021 km/h spike.
- **Plausibility bounds.** A generic Hampel filter (window 7, k = 5·MAD, plus a
  materiality gate at 10× the channel's normal step and a return-to-trend guard)
  catches isolated single-frame outliers without special-casing any frame, and
  without "repairing" real fast transitions or sub-percent sensor noise.
  Recording gaps > 1 s are marked as no-data intervals and never interpolated
  across.

Segmentation follows the same spirit: a segment is a racing lap only if it passes
three **independent** tests — full coverage, continuity, and racing pace — and
the result is cross-checked against the `lap` field and lap-time consistency
(3·MAD), with disagreements reported rather than silently resolved.

### Why corner detection is steering-median based and brake-independent
A corner is a property of the **track**, not the driver, so it is detected on the
median |steering| profile with a hysteresis threshold. The 7-corner result is
invariant for any enter threshold in ≈ [1, 34]° — bounded below by the
straight-noise ceiling (~1°) and above by the smallest corner's peak (T2, 34.3°);
8° sits comfortably inside. Detection runs on the profile rotated so index 0 is on
a straight, so a corner over the start/finish line stays one corner.
**Brake is never used to find corners.** On this track T2 (~pos 0.19) is taken
with 33° of steering and ~1% brake, and T5 (~pos 0.58) with ~21% brake — a
brake-triggered detector would miss the first and misjudge the second. The
steering-median detector finds all seven.

### Why the apex is geometric
Apex = the position of **peak median |steering|**, deliberately *not* the speed
minimum. Defining the apex by minimum speed would locate it using the driver's
own line and then grade the driver against himself; the steering peak is a fixed
geometric property of the corner, the same reference for every lap.

### The radio call is grounded by construction
The radio line is composed by a deterministic template strictly from computed
values (corner ID, metres, km/h, tenths). If `ANTHROPIC_API_KEY` is set, an
optional LLM path (Claude, `claude-opus-4-8`) rephrases the computed findings
JSON — and then a **grounding validator** checks every number and every corner
reference in the LLM output against the findings, rejecting and falling back to
the template if anything cannot be traced. The validator is a real, tested
function (`src/radio/grounding.ts`): it rejects a fabricated corner and a wrong
number.

---

## Layout

```
src/
  types.ts        wire vs domain types (deci-degree decode boundary)
  math.ts         median, MAD, meanAD fallback, quantile, pearson, lerp
  decode.ts       parse, decode tyres, sort by ts, drop duplicates
  repair.ts       Hampel + materiality + spd<->position cross-check + gap detection
  segment.ts      lap segmentation + 3 independent tests + suspect flagging
  track.ts        track-length estimate + resample clean laps onto a pos grid
  corners.ts      median-steering hysteresis detection + per-lap agreement
  compare.ts      cumulative-time delta, per-corner/straight attribution, diagnostics
  radio/          findings -> template / optional LLM -> grounding validator
  pipeline.ts     chains the stages into one StintAnalysis
  http/           response DTOs + Hono app
  index.ts        entry point (process once, serve)
tests/            bun test suites for every stage
scripts/          laptable / cornertable / losstable / sample-output / exploratory
sample-output/    the actual JSON responses for this stint
DECISIONS.md      every constant, its derivation, and what breaks if it moves
```
