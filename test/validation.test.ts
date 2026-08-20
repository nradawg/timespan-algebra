import { describe, expect, it } from 'vitest';
import {
  TimespanError,
  freeWindows,
  fromInclusiveEnd,
  subtract,
  union,
  type TimespanErrorCode,
} from '../src/index.js';

const T = (h: number, m = 0, s = 0, ms = 0) => Date.UTC(2026, 0, 5, h, m, s, ms);

// Assert on the error class and its stable code, never on message text.
// Messages are prose for humans; the code is the contract.
const expectCode = (fn: () => unknown, code: TimespanErrorCode): TimespanError => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(TimespanError);
    const te = error as TimespanError;
    expect(te.code).toBe(code);
    return te;
  }
  throw new Error(`expected a TimespanError with code ${code}, but nothing was thrown`);
};

describe('input shape', () => {
  it('rejects a non array where a list is expected', () => {
    expectCode(() => union({ start: T(9), end: T(10) } as never), 'NOT_AN_ARRAY');
  });

  it('rejects null in place of a list', () => {
    expectCode(() => union(null as never), 'NOT_AN_ARRAY');
  });

  it('rejects a non object entry', () => {
    expectCode(() => union([42 as never]), 'NOT_AN_INTERVAL');
  });

  it('rejects a tuple entry, which is ambiguous with a nested list', () => {
    expectCode(() => union([[T(9), T(10)] as never]), 'NOT_AN_INTERVAL');
  });

  it('rejects a missing start', () => {
    expectCode(() => union([{ end: T(10) } as never]), 'NOT_AN_INTERVAL');
  });

  it('rejects a missing end', () => {
    expectCode(() => union([{ start: T(9) } as never]), 'NOT_AN_INTERVAL');
  });

  it('names the offending index and field in the message', () => {
    // The one message property that IS contractual: errors must locate
    // the bad record, or a four hundred row import is undebuggable.
    const error = expectCode(
      () => union([{ start: T(9), end: T(10) }, { start: 'tomorrow' as never, end: T(12) }]),
      'INVALID_TIMESTAMP'
    );
    expect(error.message).toContain('intervals[1].start');
  });
});

describe('timestamp validity', () => {
  it('rejects a string timestamp rather than parsing it', () => {
    expectCode(() => union([{ start: '2026-01-05T09:00Z' as never, end: T(10) }]), 'INVALID_TIMESTAMP');
  });

  it('rejects NaN', () => {
    expectCode(() => union([{ start: NaN, end: T(10) }]), 'INVALID_TIMESTAMP');
  });

  it('rejects Infinity', () => {
    expectCode(() => union([{ start: T(9), end: Infinity }]), 'INVALID_TIMESTAMP');
  });

  it('rejects an invalid Date', () => {
    expectCode(() => union([{ start: new Date('not a date'), end: T(10) }]), 'INVALID_TIMESTAMP');
  });

  it('rejects null endpoints', () => {
    expectCode(() => union([{ start: null as never, end: T(10) }]), 'INVALID_TIMESTAMP');
  });

  it('rejects fractional milliseconds, the seconds conversion smell', () => {
    expectCode(() => union([{ start: T(9) + 0.5, end: T(10) }]), 'FRACTIONAL_TIMESTAMP');
  });

  it('rejects timestamps beyond the safe integer range', () => {
    expectCode(() => union([{ start: 2 ** 53, end: 2 ** 53 + 10 }]), 'UNSAFE_TIMESTAMP');
  });
});

describe('interval structure', () => {
  it('rejects a reversed interval instead of swapping silently', () => {
    expectCode(() => union([{ start: T(10), end: T(9) }]), 'REVERSED_INTERVAL');
  });

  it('rejects a zero width interval instead of dropping it silently', () => {
    // [t, t) is mathematically harmless and operationally a red flag: it
    // is what a botched inclusive end conversion produces. Refusing it is
    // the design decision under test here.
    expectCode(() => union([{ start: T(14), end: T(14) }]), 'EMPTY_INTERVAL');
  });

  it('applies the same validation to every operand of every operation', () => {
    expectCode(() => subtract([{ start: T(10), end: T(9) }], []), 'REVERSED_INTERVAL');
    expectCode(() => subtract([{ start: T(9), end: T(10) }], [{ start: T(12), end: T(12) }]), 'EMPTY_INTERVAL');
    expectCode(() => freeWindows({ start: NaN, end: T(17) }, []), 'INVALID_TIMESTAMP');
  });

  it('validates the busy list of freeWindows with a located message', () => {
    const error = expectCode(
      () => freeWindows({ start: T(9), end: T(17) }, [{ start: T(13), end: T(12) }]),
      'REVERSED_INTERVAL'
    );
    expect(error.message).toContain('remove[0]');
  });
});

describe('fromInclusiveEnd validation', () => {
  it('requires a resolution: there is no default to guess with', () => {
    expectCode(() => fromInclusiveEnd({ start: T(13), end: T(14) }, undefined as never), 'INVALID_RESOLUTION');
  });

  it('rejects a zero resolution', () => {
    expectCode(() => fromInclusiveEnd({ start: T(13), end: T(14) }, 0), 'INVALID_RESOLUTION');
  });

  it('rejects a negative resolution', () => {
    expectCode(() => fromInclusiveEnd({ start: T(13), end: T(14) }, -1000), 'INVALID_RESOLUTION');
  });

  it('rejects a fractional resolution', () => {
    expectCode(() => fromInclusiveEnd({ start: T(13), end: T(14) }, 0.5), 'INVALID_RESOLUTION');
  });

  it('rejects a reversed inclusive interval', () => {
    expectCode(() => fromInclusiveEnd({ start: T(14), end: T(13) }, 1000), 'REVERSED_INTERVAL');
  });

  it('still validates its endpoints as strictly as everything else', () => {
    expectCode(() => fromInclusiveEnd({ start: T(13) + 0.25, end: T(14) }, 1000), 'FRACTIONAL_TIMESTAMP');
    expectCode(() => fromInclusiveEnd({ start: new Date('nope'), end: T(14) }, 1000), 'INVALID_TIMESTAMP');
  });
});

describe('error ergonomics', () => {
  it('TimespanError is a real Error with a stable name', () => {
    const error = expectCode(() => union([{ start: T(10), end: T(9) }]), 'REVERSED_INTERVAL');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('TimespanError');
  });

  it('messages render instants as ISO strings, not raw millisecond counts', () => {
    const error = expectCode(() => union([{ start: T(10), end: T(9) }]), 'REVERSED_INTERVAL');
    expect(error.message).toContain('2026-01-05T10:00:00.000Z');
  });
});
