/**
 * The set algebra: union, intersection, subtraction over half open
 * intervals.
 *
 * All three operations reduce their inputs to canonical form first: sorted
 * by start, pairwise disjoint, and with no two intervals touching. Every
 * function in this file both requires and produces that form, which is
 * what lets intersect and subtract be simple two pointer walks instead of
 * quadratic pairwise comparisons.
 *
 * The single most important decision in this file is the merge test inside
 * mergeSorted. The "obvious" way to ask whether two intervals belong to
 * the same block is the strict overlap test:
 *
 *     aStart < bEnd && bStart < aEnd
 *
 * That test is correct for "do these share an instant" and wrong for "are
 * these one block of busy time". Under half open semantics the bookings
 * [13:00, 14:00) and [14:00, 15:00) share no instant, but there is also no
 * instant between them; a person with both bookings is busy from 13:00
 * straight through to 15:00. A union built on the strict test keeps them
 * as two blocks, and any complement walk over that result emits the zero
 * width gap [14:00, 14:00) between them, which a booking UI then renders
 * as an available 14:00 appointment that does not exist. The fixtures that
 * would catch this are exactly the ones nobody writes, because visibly
 * overlapping test data never exercises exact touch. So the merge test
 * here is on touch, not overlap: a following interval joins the current
 * block when its start is at or before the block's end.
 */

import { Interval, IntervalInput, normalizeList } from './interval.js';

/**
 * Merge a start sorted list of validated intervals into canonical form.
 * Internal: assumes sorting has already happened.
 */
function mergeSorted(sorted: Interval[]): Interval[] {
  if (sorted.length === 0) return [];

  const first = sorted[0];
  // Unreachable after the length check; the guard satisfies
  // noUncheckedIndexedAccess without a non null assertion.
  if (first === undefined) return [];

  const merged: Interval[] = [{ start: first.start, end: first.end }];

  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i];
    if (next === undefined) continue;
    const current = merged[merged.length - 1];
    if (current === undefined) continue;

    // "<=" and not "<": touching intervals merge. See the file comment for
    // why the strict overlap test is the bug this library exists to avoid.
    if (next.start <= current.end) {
      // Containment check, not blind assignment: with input sorted only by
      // start, [09:00, 17:00) can be followed by [10:00, 11:00), and taking
      // the later end unconditionally would shrink the block to 11:00.
      if (next.end > current.end) {
        merged[merged.length - 1] = { start: current.start, end: next.end };
      }
    } else {
      merged.push({ start: next.start, end: next.end });
    }
  }

  return merged;
}

/** Sort validated intervals by start, tie broken by end, without mutating the input. */
function sortIntervals(intervals: Interval[]): Interval[] {
  return [...intervals].sort((a, b) => (a.start - b.start) || (a.end - b.end));
}

/**
 * Canonicalize an already validated list. The exported operations all
 * funnel through this so that intersect and subtract can rely on their
 * operands being sorted, disjoint, and touch free.
 */
export function canonicalize(intervals: Interval[]): Interval[] {
  return mergeSorted(sortIntervals(intervals));
}

/**
 * Union: merge overlapping and back to back intervals into the minimal
 * set of disjoint blocks, sorted by start.
 *
 * union([[13:00, 14:00), [14:00, 15:00)]) is the single block
 * [13:00, 15:00), not two. If you need to know that two meetings were
 * booked separately, that is calendar metadata; as sets of instants they
 * are one block of busy time.
 */
export function union(intervals: IntervalInput[]): Interval[] {
  return canonicalize(normalizeList(intervals, 'intervals'));
}

/**
 * Intersection: the instants present in both operands, as canonical
 * disjoint blocks. Useful for questions like "when are both of these
 * people free", by intersecting their free sets.
 */
export function intersect(a: IntervalInput[], b: IntervalInput[]): Interval[] {
  const left = canonicalize(normalizeList(a, 'a'));
  const right = canonicalize(normalizeList(b, 'b'));

  const out: Interval[] = [];
  let i = 0;
  let j = 0;

  while (i < left.length && j < right.length) {
    const x = left[i];
    const y = right[j];
    if (x === undefined || y === undefined) break;

    const lo = Math.max(x.start, y.start);
    const hi = Math.min(x.end, y.end);

    // Strictly less than, deliberately. When two intervals merely touch
    // (x.end === y.start) the overlap degenerates to [t, t), which is
    // empty. Pushing it anyway is how zero width intervals leak into
    // results and become phantom bookable slots downstream, so emptiness
    // is checked at the emit site, the one place it cannot be forgotten.
    if (lo < hi) {
      out.push({ start: lo, end: hi });
    }

    // Advance whichever interval ends first; it can contribute nothing
    // further. On a tie advance both, otherwise the next iteration
    // recomputes the same empty overlap and the loop stalls.
    if (x.end < y.end) {
      i++;
    } else if (y.end < x.end) {
      j++;
    } else {
      i++;
      j++;
    }
  }

  return out;
}

/**
 * Subtraction: the instants of `source` not covered by `remove`, as
 * canonical disjoint blocks. This is the complement walk that turns busy
 * time into free time, and it is where the zero width bug bites hardest,
 * so the emit sites below only ever push an interval after proving it is
 * non empty.
 */
export function subtract(source: IntervalInput[], remove: IntervalInput[]): Interval[] {
  const keep = canonicalize(normalizeList(source, 'source'));
  const cut = canonicalize(normalizeList(remove, 'remove'));

  const out: Interval[] = [];
  let j = 0;

  for (const block of keep) {
    // `cursor` is the earliest instant of `block` not yet accounted for.
    // Each removal that reaches into the block emits the surviving piece
    // to its left and advances the cursor past the removal.
    let cursor = block.start;

    // Removals that end at or before the cursor cannot affect this block
    // or any later one (blocks are sorted), so j never rewinds: the whole
    // subtraction is a single linear pass over both lists.
    while (j < cut.length) {
      const r = cut[j];
      if (r === undefined || r.end > cursor) break;
      j++;
    }

    let k = j;
    while (k < cut.length) {
      const r = cut[k];
      if (r === undefined || r.start >= block.end) break;

      // Emit the fragment between the cursor and this removal. The strict
      // "<" is the guard: when a removal starts exactly at the cursor,
      // which is precisely what back to back busy blocks produce, the
      // fragment is [t, t) and must not be emitted. An implementation that
      // pushes first and filters empties later tends to lose the filter in
      // refactors; emitting only proven non empty fragments cannot.
      if (r.start > cursor) {
        out.push({ start: cursor, end: Math.min(r.start, block.end) });
      }

      if (r.end >= block.end) {
        // Removal covers the rest of the block. Mark the block fully
        // consumed. Do not advance k: this same removal may also cover the
        // start of the next block.
        cursor = block.end;
        break;
      }

      cursor = r.end;
      k++;
    }

    // Whatever survives after the last relevant removal. Same strict
    // comparison, same reason: a block consumed exactly to its end must
    // contribute nothing, not an empty stub.
    if (cursor < block.end) {
      out.push({ start: cursor, end: block.end });
    }
  }

  return out;
}
