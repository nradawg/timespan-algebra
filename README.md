# timespan-algebra

Union, intersect, and subtract half open time intervals to compute availability and free/busy windows from overlapping bookings and blackout periods.

```ts
import { freeWindows } from 'timespan-algebra';

const free = freeWindows(
  { start: Date.UTC(2026, 0, 5, 9), end: Date.UTC(2026, 0, 5, 17) },   // working hours
  [
    { start: Date.UTC(2026, 0, 5, 13), end: Date.UTC(2026, 0, 5, 14) }, // booking
    { start: Date.UTC(2026, 0, 5, 14), end: Date.UTC(2026, 0, 5, 15) }, // back to back booking
  ]
);
// [ { 09:00 to 13:00 }, { 15:00 to 17:00 } ]  and nothing at 14:00
```

Inputs are epoch milliseconds or Date objects. Every interval is half open, [start, end): the start instant is inside, the end instant is not. Outputs are always canonical: sorted by start, disjoint, no two blocks touching, and never zero width. Zero runtime dependencies.

The full API is `union`, `intersect`, `subtract`, `freeWindows`, `fits`, `totalDuration`, and `fromInclusiveEnd`, all exported from the package root.

## The phantom 14:00 appointment

The obvious way to test whether two intervals belong together is the strict overlap test:

```ts
aStart < bEnd && bStart < aEnd
```

That test answers "do these share an instant" and it answers correctly. But it is the wrong question for merging busy time. Under half open semantics the bookings [13:00, 14:00) and [14:00, 15:00) share no instant, so the strict test calls them disjoint and a merge built on it keeps them as two blocks. There is also no instant between them: a person holding both bookings is busy from 13:00 straight through to 15:00.

Now run the complement walk that turns busy time into free time over a 09:00 to 17:00 day. The cursor starts at 09:00, emits [09:00, 13:00) before the first block, then emits the gap between the two blocks: [14:00, 14:00). That is a zero width interval, and a booking UI that renders each free interval as a slot renders it as an open 14:00 appointment. A customer books it. The appointment has zero duration and collides with both neighbouring bookings.

The inclusive end variant of the same bug is quieter. Systems that store "13:00 to 13:59:59.999" for a one hour booking leave a real one millisecond gap before the next booking at 14:00. No zero width interval anywhere, every individual record looks fine, and the free/busy result contains a one millisecond slot that counts as availability.

Both bugs share a hiding place: test fixtures. Intervals invented for tests visibly overlap or visibly gap, because that is what a human writing a fixture reaches for. Exact touch, where end equals start to the millisecond, almost never appears in handwritten data, so both bugs pass the suite and surface in production, where back to back bookings are the normal case rather than the exotic one.

## How this library avoids it

**Merging is on touch, not overlap.** The union coalesces a following interval into the current block when its start is at or before the block's end: `next.start <= current.end`, with equality included deliberately. [13:00, 14:00) and [14:00, 15:00) union to the single block [13:00, 15:00), so the complement walk never sees a boundary at 14:00 at all. The seam cannot leak because it no longer exists.

**Emit sites prove non emptiness.** Independently of the union, `subtract` and `intersect` only push an interval after checking it has positive width, at the point of emission. An implementation that pushes everything and filters empties afterwards tends to lose the filter in a refactor; a strict comparison at each emit site cannot be bypassed without failing the boundary tests. Free/busy results therefore never contain a zero width interval even if a future change weakens the union.

**Inclusive ends are converted at a declared boundary.** `fromInclusiveEnd(interval, resolutionMs)` turns "ends at 13:59:59.999" into "ends before 14:00:00.000" by adding one unit of the stated resolution: 1 for millisecond data, 1000 for second data, 60000 for minute data, 86400000 for iCal style all day events. The resolution is required and has no default, because inferring it from how round a number looks would convert clean data exactly wrong. Note the asymmetry with everything else in the library: under inclusive semantics start equal to end is one unit long, not empty, and the function accepts it.

**Everything else is refused, loudly.** The algebra depends on exact integer equality to detect touch, so anything that undermines exactness is rejected with a `TimespanError` carrying a stable `code` and a message that names the offending index and field:

- Fractional milliseconds (`FRACTIONAL_TIMESTAMP`): usually a seconds value converted with the wrong factor, and floats make adjacent intervals fail the equality test in rounding dependent ways.
- Zero width intervals (`EMPTY_INTERVAL`): [t, t) would vanish harmlessly from every result, which is exactly why passing one is refused; it is the signature of a botched inclusive end conversion, and dropping it silently hides that upstream bug.
- Reversed intervals, NaN, Infinity, invalid Dates, string timestamps, values beyond the safe integer range: each is an upstream defect the library refuses to repair by guessing.

Assert on `error.code`, not on message text. Messages are prose for humans and may be reworded.

## Known limitations

- Timestamps are integer epoch milliseconds. There is no sub millisecond precision, no timezone handling, and no calendar arithmetic; "9 to 5 local time each weekday" must be expanded into concrete UTC intervals by the caller before this library sees them.
- The interval representation is `{ start, end }` objects only. Tuples are rejected rather than accepted alongside objects, because a two element tuple is ambiguous with an array of two intervals.
- Operations validate and canonicalize their inputs on every call. For repeated queries against the same large busy set, that repeated canonicalization is wasted work; there is currently no way to pre canonicalize once and reuse the result with validation skipped.
- `freeWindows` returns every free interval, including very short ones that are genuinely free. Filtering out slots too short to book (for example under 15 minutes) is calendar policy, not set algebra, and is left to the caller.

## Test

```bash
npm install
npm test   # 96 tests: exact touch merging, zero width guards, the millisecond sliver, validation codes
```

The suite includes the naive strict overlap implementation inline and demonstrates it emitting the phantom [14:00, 14:00) slot on the exact fixture where this library does not, plus 600 randomized rounds on a coarse time grid chosen so that exact touch happens constantly instead of never.

## License

MIT
