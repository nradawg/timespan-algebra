import { describe, expect, it } from 'vitest';
import { intersect, subtract, union, type Interval } from '../src/index.js';

// All fixtures live on one UTC day so failures print recognisable times.
const T = (h: number, m = 0, s = 0, ms = 0) => Date.UTC(2026, 0, 5, h, m, s, ms);
const iv = (start: number, end: number): Interval => ({ start, end });

describe('union: exact touch, the case naive overlap tests never see', () => {
  it('merges back to back intervals [13,14) and [14,15) into one block', () => {
    expect(union([iv(T(13), T(14)), iv(T(14), T(15))])).toEqual([iv(T(13), T(15))]);
  });

  it('merges a chain of touching intervals into a single block', () => {
    const chain = [iv(T(9), T(10)), iv(T(10), T(11)), iv(T(11), T(12)), iv(T(12), T(13))];
    expect(union(chain)).toEqual([iv(T(9), T(13))]);
  });

  it('merges touching intervals regardless of input order', () => {
    expect(union([iv(T(14), T(15)), iv(T(13), T(14))])).toEqual([iv(T(13), T(15))]);
  });

  it('a naive strict overlap merge fails exactly where this union succeeds', () => {
    // The reference implementation under indictment: merge only when the
    // strict overlap test (aStart < bEnd && bStart < aEnd) says the pair
    // shares an instant. This is the version that passes every fixture
    // built from visibly overlapping intervals.
    const naiveUnion = (intervals: Interval[]): Interval[] => {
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

    const backToBack = [iv(T(13), T(14)), iv(T(14), T(15))];

    // On overlapping data the two implementations agree, which is why the
    // naive one survives review.
    const overlapping = [iv(T(13), T(14, 30)), iv(T(14), T(15))];
    expect(naiveUnion(overlapping)).toEqual(union(overlapping));

    // On exact touch they diverge: naive keeps two blocks, leaving a seam
    // at 14:00 for a complement walk to fall into.
    expect(naiveUnion(backToBack)).toHaveLength(2);
    expect(union(backToBack)).toEqual([iv(T(13), T(15))]);
  });

  it('does not merge intervals separated by a single millisecond', () => {
    // 1ms apart is a real gap. Merging it would hide the inclusive end
    // storage bug instead of exposing it; the data says there is free time
    // and the algebra must report the data, not repair it.
    expect(union([iv(T(13), T(13, 59, 59, 999)), iv(T(14), T(15))])).toEqual([
      iv(T(13), T(13, 59, 59, 999)),
      iv(T(14), T(15)),
    ]);
  });

  it('merges duplicates into one', () => {
    expect(union([iv(T(9), T(10)), iv(T(9), T(10)), iv(T(9), T(10))])).toEqual([iv(T(9), T(10))]);
  });

  it('a contained interval does not shrink its container', () => {
    // Sorting by start puts [9,17) before [10,11); a merge that blindly
    // takes the later end would cut the day short at 11:00.
    expect(union([iv(T(9), T(17)), iv(T(10), T(11))])).toEqual([iv(T(9), T(17))]);
  });

  it('handles overlap, containment, and touch in one messy pile', () => {
    const pile = [
      iv(T(15), T(16)),
      iv(T(9), T(11)),
      iv(T(10), T(12)),
      iv(T(12), T(13)),
      iv(T(9, 30), T(10)),
      iv(T(16), T(17)),
    ];
    expect(union(pile)).toEqual([iv(T(9), T(13)), iv(T(15), T(17))]);
  });

  it('returns [] for an empty list', () => {
    expect(union([])).toEqual([]);
  });

  it('accepts Date objects and returns integer milliseconds', () => {
    const result = union([{ start: new Date(T(13)), end: new Date(T(14)) }, iv(T(14), T(15))]);
    expect(result).toEqual([iv(T(13), T(15))]);
    expect(Number.isInteger(result[0]?.start)).toBe(true);
  });

  it('does not mutate its input array or its input intervals', () => {
    const a = iv(T(14), T(15));
    const b = iv(T(13), T(14));
    const input = [a, b];
    union(input);
    expect(input).toEqual([iv(T(14), T(15)), iv(T(13), T(14))]);
    expect(a).toEqual(iv(T(14), T(15)));
  });

  it('output is canonical: sorted, disjoint, and never touching', () => {
    const result = union([iv(T(12), T(13)), iv(T(9), T(10)), iv(T(10), T(11))]);
    for (let i = 1; i < result.length; i++) {
      const prev = result[i - 1];
      const next = result[i];
      if (!prev || !next) throw new Error('unexpected hole in result');
      expect(next.start).toBeGreaterThan(prev.end);
    }
  });
});

describe('intersect', () => {
  it('touching intervals intersect to nothing, not to a zero width interval', () => {
    expect(intersect([iv(T(13), T(14))], [iv(T(14), T(15))])).toEqual([]);
  });

  it('computes a plain overlap', () => {
    expect(intersect([iv(T(9), T(12))], [iv(T(10), T(14))])).toEqual([iv(T(10), T(12))]);
  });

  it('containment intersects to the smaller interval', () => {
    expect(intersect([iv(T(9), T(17))], [iv(T(12), T(13))])).toEqual([iv(T(12), T(13))]);
  });

  it('identical intervals intersect to themselves', () => {
    expect(intersect([iv(T(9), T(10))], [iv(T(9), T(10))])).toEqual([iv(T(9), T(10))]);
  });

  it('one long interval against many short ones yields each overlap', () => {
    const result = intersect(
      [iv(T(9), T(17))],
      [iv(T(8), T(10)), iv(T(11), T(12)), iv(T(16, 30), T(18))]
    );
    expect(result).toEqual([iv(T(9), T(10)), iv(T(11), T(12)), iv(T(16, 30), T(17))]);
  });

  it('canonicalizes both operands first, so touching inputs behave as one block', () => {
    // [9,10) and [10,11) on the left are one block [9,11); intersecting
    // with [9:30, 10:30) must give the contiguous [9:30, 10:30), not two
    // fragments split at the phantom 10:00 seam.
    const result = intersect(
      [iv(T(9), T(10)), iv(T(10), T(11))],
      [iv(T(9, 30), T(10, 30))]
    );
    expect(result).toEqual([iv(T(9, 30), T(10, 30))]);
  });

  it('disjoint operands intersect to []', () => {
    expect(intersect([iv(T(9), T(10))], [iv(T(11), T(12))])).toEqual([]);
  });

  it('either operand empty gives []', () => {
    expect(intersect([], [iv(T(9), T(10))])).toEqual([]);
    expect(intersect([iv(T(9), T(10))], [])).toEqual([]);
  });

  it('is symmetric', () => {
    const a = [iv(T(9), T(11)), iv(T(13), T(15))];
    const b = [iv(T(10), T(14))];
    expect(intersect(a, b)).toEqual(intersect(b, a));
  });

  it('never emits a zero width interval even across many tie boundaries', () => {
    const a = [iv(T(9), T(10)), iv(T(11), T(12)), iv(T(13), T(14))];
    const b = [iv(T(10), T(11)), iv(T(12), T(13)), iv(T(14), T(15))];
    const result = intersect(a, b);
    expect(result).toEqual([]);
  });
});

describe('subtract', () => {
  it('removing a touching interval removes nothing and leaves no debris', () => {
    expect(subtract([iv(T(9), T(14))], [iv(T(14), T(15))])).toEqual([iv(T(9), T(14))]);
  });

  it('removal starting exactly at the source start emits no zero width head', () => {
    expect(subtract([iv(T(9), T(17))], [iv(T(9), T(10))])).toEqual([iv(T(10), T(17))]);
  });

  it('removal ending exactly at the source end emits no zero width tail', () => {
    expect(subtract([iv(T(9), T(17))], [iv(T(16), T(17))])).toEqual([iv(T(9), T(16))]);
  });

  it('removal equal to the source consumes it entirely', () => {
    expect(subtract([iv(T(9), T(17))], [iv(T(9), T(17))])).toEqual([]);
  });

  it('a middle removal splits the source in two', () => {
    expect(subtract([iv(T(9), T(17))], [iv(T(12), T(13))])).toEqual([
      iv(T(9), T(12)),
      iv(T(13), T(17)),
    ]);
  });

  it('back to back removals consume one contiguous span, leaving no slot between them', () => {
    const result = subtract([iv(T(9), T(17))], [iv(T(13), T(14)), iv(T(14), T(15))]);
    expect(result).toEqual([iv(T(9), T(13)), iv(T(15), T(17))]);
    for (const block of result) {
      expect(block.end).toBeGreaterThan(block.start);
    }
  });

  it('removals overlapping the edges are clipped to the source', () => {
    expect(subtract([iv(T(9), T(17))], [iv(T(8), T(10)), iv(T(16), T(18))])).toEqual([
      iv(T(10), T(16)),
    ]);
  });

  it('a removal spanning multiple source blocks consumes from each', () => {
    expect(
      subtract([iv(T(9), T(11)), iv(T(12), T(14))], [iv(T(10), T(13))])
    ).toEqual([iv(T(9), T(10)), iv(T(13), T(14))]);
  });

  it('removals entirely outside the source change nothing', () => {
    expect(subtract([iv(T(9), T(10))], [iv(T(7), T(8)), iv(T(11), T(12))])).toEqual([
      iv(T(9), T(10)),
    ]);
  });

  it('subtracting [] returns the canonical source', () => {
    expect(subtract([iv(T(10), T(11)), iv(T(9), T(10))], [])).toEqual([iv(T(9), T(11))]);
  });

  it('subtracting from [] returns []', () => {
    expect(subtract([], [iv(T(9), T(10))])).toEqual([]);
  });

  it('overlapping removals are unioned before subtracting, so double booked time is cut once', () => {
    expect(
      subtract([iv(T(9), T(17))], [iv(T(12), T(14)), iv(T(13), T(15))])
    ).toEqual([iv(T(9), T(12)), iv(T(15), T(17))]);
  });

  it('a one millisecond removal carves a one millisecond hole', () => {
    // Exactness cuts both ways: the algebra must neither invent slivers
    // nor swallow real ones.
    expect(subtract([iv(T(9), T(10))], [iv(T(9, 30), T(9, 30, 0, 1))])).toEqual([
      iv(T(9), T(9, 30)),
      iv(T(9, 30, 0, 1), T(10)),
    ]);
  });
});

describe('algebraic identities on adversarial boundary data', () => {
  // A tiny deterministic PRNG so the fixture is reproducible across runs
  // and node versions; Math.random would make failures unrepeatable.
  const mulberry32 = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Endpoints drawn from a tiny grid of hour marks, so exact touch and
  // exact equality happen constantly instead of never. Fixtures drawn
  // from a wide continuous range are precisely how the strict overlap bug
  // stays hidden.
  const randomIntervals = (rand: () => number, count: number): Interval[] => {
    const out: Interval[] = [];
    for (let i = 0; i < count; i++) {
      const startHour = Math.floor(rand() * 10);
      const span = 1 + Math.floor(rand() * 3);
      out.push(iv(T(startHour), T(startHour + span)));
    }
    return out;
  };

  const assertCanonical = (result: Interval[]) => {
    for (let i = 0; i < result.length; i++) {
      const block = result[i];
      if (!block) throw new Error('unexpected hole in result');
      expect(block.end).toBeGreaterThan(block.start);
      const prev = result[i - 1];
      if (prev) expect(block.start).toBeGreaterThan(prev.end);
    }
  };

  it('union output is always canonical over 200 gridded random cases', () => {
    const rand = mulberry32(20260105);
    for (let round = 0; round < 200; round++) {
      assertCanonical(union(randomIntervals(rand, 6)));
    }
  });

  it('subtract then union restores the whole: (a minus b) union (a intersect b) equals union(a)', () => {
    const rand = mulberry32(424242);
    for (let round = 0; round < 200; round++) {
      const a = randomIntervals(rand, 5);
      const b = randomIntervals(rand, 5);
      const rebuilt = union([...subtract(a, b), ...intersect(a, b)]);
      expect(rebuilt).toEqual(union(a));
      assertCanonical(subtract(a, b));
      assertCanonical(intersect(a, b));
    }
  });

  it('subtraction result never intersects what was removed', () => {
    const rand = mulberry32(7);
    for (let round = 0; round < 200; round++) {
      const a = randomIntervals(rand, 5);
      const b = randomIntervals(rand, 5);
      expect(intersect(subtract(a, b), b)).toEqual([]);
    }
  });
});
