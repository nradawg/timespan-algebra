import { describe, expect, it } from 'vitest';
import {
  fits,
  freeWindows,
  fromInclusiveEnd,
  totalDuration,
  union,
  type Interval,
} from '../src/index.js';

const T = (h: number, m = 0, s = 0, ms = 0) => Date.UTC(2026, 0, 5, h, m, s, ms);
const iv = (start: number, end: number): Interval => ({ start, end });

describe('freeWindows: the phantom 14:00 appointment', () => {
  it('back to back bookings produce no zero width free slot at the seam', () => {
    const free = freeWindows(iv(T(9), T(17)), [iv(T(13), T(14)), iv(T(14), T(15))]);
    expect(free).toEqual([iv(T(9), T(13)), iv(T(15), T(17))]);
  });

  it('the naive complement walk emits the phantom slot; this library must not', () => {
    // The naive pipeline, spelled out: strict overlap merge, then a cursor
    // walk that pushes every gap without checking width. This is the code
    // the README indicts, reproduced so the divergence is a test result
    // rather than a claim.
    const naiveMerge = (intervals: Interval[]): Interval[] => {
      const sorted = [...intervals].sort((a, b) => a.start - b.start);
      const out: Interval[] = [];
      for (const next of sorted) {
        const last = out[out.length - 1];
        if (last && next.start < last.end) {
          out[out.length - 1] = iv(last.start, Math.max(last.end, next.end));
        } else {
          out.push(next);
        }
      }
      return out;
    };
    const naiveFree = (window: Interval, busy: Interval[]): Interval[] => {
      const out: Interval[] = [];
      let cursor = window.start;
      for (const b of naiveMerge(busy)) {
        out.push(iv(cursor, b.start));
        cursor = Math.max(cursor, b.end);
      }
      out.push(iv(cursor, window.end));
      return out;
    };

    const window = iv(T(9), T(17));
    const busy = [iv(T(13), T(14)), iv(T(14), T(15))];

    const naive = naiveFree(window, busy);
    const phantom = naive.find((slot) => slot.start === slot.end);
    expect(phantom).toEqual(iv(T(14), T(14)));

    const real = freeWindows(window, busy);
    expect(real.some((slot) => slot.start === slot.end)).toBe(false);
    expect(real.some((slot) => slot.start === T(14))).toBe(false);
  });

  it('a fully booked window has no free time, not an empty stub at either edge', () => {
    expect(freeWindows(iv(T(9), T(17)), [iv(T(9), T(17))])).toEqual([]);
  });

  it('a window tiled edge to edge by touching bookings is completely full', () => {
    const busy = [iv(T(9), T(11)), iv(T(11), T(13)), iv(T(13), T(15)), iv(T(15), T(17))];
    expect(freeWindows(iv(T(9), T(17)), busy)).toEqual([]);
  });

  it('no bookings means the whole window is free', () => {
    expect(freeWindows(iv(T(9), T(17)), [])).toEqual([iv(T(9), T(17))]);
  });

  it('bookings outside the window do not create free time beyond it', () => {
    const free = freeWindows(iv(T(9), T(17)), [iv(T(6), T(7)), iv(T(19), T(20))]);
    expect(free).toEqual([iv(T(9), T(17))]);
  });

  it('bookings overlapping the window edges are clipped', () => {
    const free = freeWindows(iv(T(9), T(17)), [iv(T(8), T(9, 30)), iv(T(16, 30), T(18))]);
    expect(free).toEqual([iv(T(9, 30), T(16, 30))]);
  });

  it('double booked time is subtracted once, not twice', () => {
    const free = freeWindows(iv(T(9), T(17)), [iv(T(10), T(12)), iv(T(11), T(13))]);
    expect(free).toEqual([iv(T(9), T(10)), iv(T(13), T(17))]);
  });

  it('accepts multiple windows, such as split working hours', () => {
    const free = freeWindows(
      [iv(T(9), T(12)), iv(T(13), T(17))],
      [iv(T(10), T(11)), iv(T(13), T(14))]
    );
    expect(free).toEqual([iv(T(9), T(10)), iv(T(11), T(12)), iv(T(14), T(17))]);
  });

  it('touching windows behave as one continuous window', () => {
    // Morning shift [9,13) and afternoon shift [13,17) with a booking
    // spanning the shift change: free time must flow across 13:00, not
    // fragment there.
    const free = freeWindows([iv(T(9), T(13)), iv(T(13), T(17))], [iv(T(12), T(14))]);
    expect(free).toEqual([iv(T(9), T(12)), iv(T(14), T(17))]);
  });

  it('a booking exactly at the start of the window leaves no zero width slot before it', () => {
    expect(freeWindows(iv(T(9), T(17)), [iv(T(9), T(10))])).toEqual([iv(T(10), T(17))]);
  });

  it('a booking exactly at the end of the window leaves no zero width slot after it', () => {
    expect(freeWindows(iv(T(9), T(17)), [iv(T(16), T(17))])).toEqual([iv(T(9), T(16))]);
  });
});

describe('fromInclusiveEnd: the one millisecond sliver', () => {
  it('converts a millisecond precision inclusive end to a clean half open end', () => {
    expect(fromInclusiveEnd(iv(T(13), T(13, 59, 59, 999)), 1)).toEqual(iv(T(13), T(14)));
  });

  it('raw inclusive end data honestly reports the sliver; converted data does not', () => {
    // The booking system stored the 13:00 to 14:00 booking with an
    // inclusive end of 13:59:59.999. Passed through raw, the data really
    // does contain a free millisecond before the 14:00 booking, and the
    // algebra must report the data as given rather than guess at repairs.
    const window = iv(T(9), T(17));
    const rawBusy = [iv(T(13), T(13, 59, 59, 999)), iv(T(14), T(15))];
    const rawFree = freeWindows(window, rawBusy);
    const sliver = rawFree.find((slot) => slot.end - slot.start === 1);
    expect(sliver).toEqual(iv(T(13, 59, 59, 999), T(14)));

    // The fix is declared at the boundary, once, instead of a hand written
    // plus one at every call site: convert the inclusive interval, then
    // the seam closes and the sliver is gone.
    const fixedBusy = [fromInclusiveEnd(iv(T(13), T(13, 59, 59, 999)), 1), iv(T(14), T(15))];
    const fixedFree = freeWindows(window, fixedBusy);
    expect(fixedFree).toEqual([iv(T(9), T(13)), iv(T(15), T(17))]);
    expect(fixedFree.some((slot) => slot.end - slot.start === 1)).toBe(false);
  });

  it('converts second precision inclusive ends', () => {
    expect(fromInclusiveEnd(iv(T(13), T(13, 59, 59)), 1000)).toEqual(iv(T(13), T(14)));
  });

  it('converts minute precision inclusive ends', () => {
    expect(fromInclusiveEnd(iv(T(13), T(13, 59)), 60_000)).toEqual(iv(T(13), T(14)));
  });

  it('converts whole day inclusive ends, the iCal all day case', () => {
    const day = 86_400_000;
    const jan5 = Date.UTC(2026, 0, 5);
    const jan7 = Date.UTC(2026, 0, 7);
    const jan8 = Date.UTC(2026, 0, 8);
    // "January 5 through January 7" inclusive is three days, ending as the
    // 8th begins.
    expect(fromInclusiveEnd({ start: jan5, end: jan7 }, day)).toEqual({ start: jan5, end: jan8 });
  });

  it('accepts start equal to end, because inclusively that is one unit, not empty', () => {
    expect(fromInclusiveEnd(iv(T(13), T(13)), 60_000)).toEqual(iv(T(13), T(13, 1)));
  });

  it('its output composes with union to close the seam', () => {
    const a = fromInclusiveEnd(iv(T(13), T(13, 59, 59, 999)), 1);
    const b = iv(T(14), T(15));
    expect(union([a, b])).toEqual([iv(T(13), T(15))]);
  });
});

describe('totalDuration', () => {
  it('sums disjoint blocks', () => {
    expect(totalDuration([iv(T(9), T(10)), iv(T(12), T(13))])).toBe(7_200_000);
  });

  it('counts double booked time once', () => {
    expect(totalDuration([iv(T(9), T(11)), iv(T(10), T(12))])).toBe(3 * 3_600_000);
  });

  it('counts touching blocks with no phantom boundary loss', () => {
    expect(totalDuration([iv(T(9), T(10)), iv(T(10), T(11))])).toBe(2 * 3_600_000);
  });

  it('an empty list has zero duration', () => {
    expect(totalDuration([])).toBe(0);
  });
});

describe('fits', () => {
  const window = iv(T(9), T(17));
  const busy = [iv(T(13), T(14)), iv(T(14), T(15))];

  it('a slot inside free time fits', () => {
    expect(fits(iv(T(9), T(10)), window, busy)).toBe(true);
  });

  it('a slot overlapping a booking does not fit', () => {
    expect(fits(iv(T(12, 30), T(13, 30)), window, busy)).toBe(false);
  });

  it('the phantom 14:00 slot cannot be booked: nothing fits at the seam', () => {
    expect(fits(iv(T(14), T(14, 30)), window, busy)).toBe(false);
  });

  it('a slot ending exactly where a booking starts fits', () => {
    expect(fits(iv(T(12), T(13)), window, busy)).toBe(true);
  });

  it('a slot starting exactly where a booking ends fits', () => {
    expect(fits(iv(T(15), T(16)), window, busy)).toBe(true);
  });

  it('a slot outside the window does not fit', () => {
    expect(fits(iv(T(7), T(8)), window, busy)).toBe(false);
  });

  it('a slot straddling the window edge does not fit', () => {
    expect(fits(iv(T(16, 30), T(17, 30)), window, busy)).toBe(false);
  });

  it('a slot spanning two windows separated by a real gap does not fit', () => {
    expect(fits(iv(T(11, 30), T(13, 30)), [iv(T(9), T(12)), iv(T(13), T(17))], [])).toBe(false);
  });

  it('a slot spanning two touching windows fits, because they are one window', () => {
    expect(fits(iv(T(12, 30), T(13, 30)), [iv(T(9), T(13)), iv(T(13), T(17))], [])).toBe(true);
  });
});
