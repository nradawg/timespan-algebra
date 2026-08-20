/**
 * timespan-algebra: union, intersect, and subtract half open time
 * intervals to compute availability and free/busy windows from
 * overlapping bookings and blackout periods.
 *
 * Every interval is half open, [start, end): the start instant is inside,
 * the end instant is not. That convention is what makes back to back
 * bookings such as [13:00, 14:00) and [14:00, 15:00) cover 13:00 to 15:00
 * with no gap and no shared instant, and the whole library is built
 * around honouring it exactly. Two intervals that touch merge in a union,
 * produce nothing in an intersection, and leave no zero width residue in
 * a subtraction.
 *
 * Inputs are epoch milliseconds or Date objects. Outputs are always plain
 * integer epoch millisecond intervals in canonical form: sorted by start,
 * pairwise disjoint, no two blocks touching, and never zero width.
 */

export {
  TimespanError,
  type TimespanErrorCode,
  type Interval,
  type IntervalInput,
} from './interval.js';

export { union, intersect, subtract } from './algebra.js';

export { freeWindows, fromInclusiveEnd, totalDuration, fits } from './availability.js';
