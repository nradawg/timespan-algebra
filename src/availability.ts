/**
 * Availability: the questions people actually ask a calendar.
 *
 * freeWindows answers "given these working hours and these bookings and
 * blackouts, when is this resource free". fromInclusiveEnd exists because
 * a large fraction of real booking data does not arrive as half open
 * intervals at all, and converting it by hand is where the one
 * millisecond sliver bug is born.
 */

import { Interval, IntervalInput, TimespanError, normalizeInterval, normalizeList, toEpochMs, describeInstant } from './interval.js';
import { canonicalize, subtract } from './algebra.js';

/**
 * Compute free time: the parts of `windows` not covered by `busy`.
 *
 * `windows` is the availability frame (working hours, an on call rota, a
 * room's opening hours) and may be a single interval or a list. `busy` is
 * every booking and blackout, overlapping and unsorted as they come; they
 * are unioned before subtracting, so double booked time is counted once.
 *
 * The result is canonical: sorted, disjoint, no touching blocks, and
 * never containing a zero width interval. Back to back bookings such as
 * [13:00, 14:00) and [14:00, 15:00) produce no phantom [14:00, 14:00)
 * free slot, because the union merges them into one block before the
 * complement walk ever sees a boundary at 14:00. The subtraction's emit
 * guards make the same promise independently, so the invariant does not
 * rest on a single line surviving future refactors.
 */
export function freeWindows(
  windows: IntervalInput | IntervalInput[],
  busy: IntervalInput[]
): Interval[] {
  const windowList = Array.isArray(windows) ? windows : [windows];
  // subtract() validates and canonicalizes both operands itself, so free
  // time is literally the set difference, with every guarantee about
  // adjacency and zero width intervals inherited from one code path
  // instead of re implemented here.
  return subtract(windowList, busy);
}

/**
 * Convert an interval whose `end` is INCLUSIVE at a known resolution into
 * a proper half open interval.
 *
 * Inclusive ends are everywhere: SQL BETWEEN queries, iCal all day
 * events, systems that store "13:00 to 13:59:59.999" for a one hour
 * booking, spreadsheets where the end cell is "the last occupied minute".
 * The hand conversion people write is `end + 1`, inlined at each call
 * site, sometimes forgotten, and when it is forgotten the booking ends at
 * 13:59:59.999, its neighbour starts at 14:00:00.000, and the one
 * millisecond between them is genuinely free according to the data. The
 * algebra then reports it, correctly, and the bug hunt starts in the
 * wrong module. Data that means "through the last unit" must say so at
 * the boundary where it enters interval land; this function is that
 * boundary.
 *
 * `resolutionMs` is the size of the unit the inclusive end names: 1 for
 * millisecond precision data, 1000 for "ends at second 59", 60000 for
 * "ends at minute 59", 86400000 for all day events. It is required and
 * has no default, because guessing the resolution from how round the
 * number looks would convert 14:00:00.000 exactly wrong.
 */
export function fromInclusiveEnd(interval: IntervalInput, resolutionMs: number): Interval {
  if (typeof resolutionMs !== 'number' || !Number.isInteger(resolutionMs) || resolutionMs <= 0) {
    throw new TimespanError(
      'INVALID_RESOLUTION',
      `resolutionMs is ${typeof resolutionMs === 'number' ? resolutionMs : typeof resolutionMs} ` +
        `but must be a positive integer number of milliseconds. It is the size of the unit your ` +
        `inclusive end refers to: 1 for millisecond data, 1000 for second data, 60000 for minute ` +
        `data, 86400000 for whole days. There is no default because the resolution is a fact about ` +
        `your source data that this library cannot infer, and inferring it wrong would shift every ` +
        `end by the wrong amount.`
    );
  }

  // normalizeInterval cannot be reused here, because its rules are for
  // half open data. Under inclusive semantics start === end is not an
  // empty interval; it is one unit long ("the 13:00 slot, through the
  // 13:00 slot"). So endpoints are validated individually and the only
  // structural rejection is a genuinely reversed pair.
  const start = toEpochMs(interval?.start, 'interval.start');
  const inclusiveEnd = toEpochMs(interval?.end, 'interval.end');

  if (inclusiveEnd < start) {
    throw new TimespanError(
      'REVERSED_INTERVAL',
      `The inclusive interval runs backwards: start ${describeInstant(start)} is after its ` +
        `inclusive end ${describeInstant(inclusiveEnd)}. Even under inclusive semantics the end ` +
        `must be at or after the start; a reversed pair usually means the fields were read in the ` +
        `wrong order upstream. Fix the producer rather than swapping here.`
    );
  }

  return { start, end: inclusiveEnd + resolutionMs };
}

/**
 * Total covered milliseconds of a set of intervals, after unioning, so
 * overlapping bookings are not double counted. Handy for utilisation
 * reports ("6.5 of 8 working hours booked") without hand rolling the
 * same union that freeWindows already does.
 */
export function totalDuration(intervals: IntervalInput[]): number {
  const canonical = canonicalize(normalizeList(intervals, 'intervals'));
  let total = 0;
  for (const block of canonical) {
    total += block.end - block.start;
  }
  return total;
}

/**
 * True when `candidate` fits entirely inside the free time defined by
 * `windows` minus `busy`: the "can I book this slot" primitive. The
 * candidate is validated with the same strictness as everything else, so
 * a zero width candidate is rejected rather than trivially fitting.
 */
export function fits(
  candidate: IntervalInput,
  windows: IntervalInput | IntervalInput[],
  busy: IntervalInput[]
): boolean {
  const want = normalizeInterval(candidate, 'candidate');
  const free = freeWindows(windows, busy);
  // Free time is canonical, so the candidate fits if and only if a single
  // free block contains it; it can never straddle two blocks, because two
  // touching free blocks would have been merged.
  for (const block of free) {
    if (block.start <= want.start && want.end <= block.end) return true;
    if (block.start > want.start) break;
  }
  return false;
}
