/**
 * Interval representation and validation for timespan-algebra.
 *
 * Everything in this library operates on half open intervals [start, end):
 * start is inside the interval, end is not. Half open is the only
 * convention under which "13:00 to 14:00" followed by "14:00 to 15:00"
 * covers 13:00 to 15:00 with no gap and no double counted instant, which
 * is exactly the property a booking calendar needs.
 *
 * Validation here is deliberately strict, and the strictness is not
 * pedantry. The operations in algebra.ts rely on exact integer equality to
 * decide whether two intervals touch. A single sloppy input (a float left
 * over from a seconds to milliseconds conversion, an invalid Date, a
 * swapped start and end, an inclusive end stored as 13:59:59.999) turns
 * "these two bookings are adjacent" into "these two bookings have a one
 * millisecond gap", and a complement walk then reports that gap as free
 * time. Refusing bad input at the door is what keeps the algebra
 * trustworthy, so every rejection below explains what was wrong, why the
 * library cannot guess its way past it, and what the caller should do.
 */

export type TimespanErrorCode =
  | 'NOT_AN_ARRAY'
  | 'NOT_AN_INTERVAL'
  | 'INVALID_TIMESTAMP'
  | 'FRACTIONAL_TIMESTAMP'
  | 'UNSAFE_TIMESTAMP'
  | 'REVERSED_INTERVAL'
  | 'EMPTY_INTERVAL'
  | 'INVALID_RESOLUTION';

/**
 * Every failure this library raises is a TimespanError carrying a stable
 * machine readable `code`. Assert on the code, not on the message text:
 * messages are written for humans and may be reworded, while codes are
 * part of the public contract.
 */
export class TimespanError extends Error {
  readonly code: TimespanErrorCode;

  constructor(code: TimespanErrorCode, message: string) {
    super(message);
    this.name = 'TimespanError';
    this.code = code;
  }
}

/** A validated half open interval. `start` is included, `end` is not. */
export interface Interval {
  readonly start: number;
  readonly end: number;
}

/**
 * What callers may pass in: epoch milliseconds or Date objects, in any
 * mix. Outputs are always plain integer epoch milliseconds, because a
 * returned Date invites callers to mutate it and because mixed number and
 * Date output shapes make downstream comparisons error prone.
 */
export interface IntervalInput {
  start: number | Date;
  end: number | Date;
}

/**
 * Render an instant for an error message. ISO 8601 when the value is a
 * representable date, the raw number otherwise, so a message about a
 * corrupted timestamp never itself throws while being built.
 */
export function describeInstant(ms: number): string {
  if (Number.isInteger(ms) && Math.abs(ms) <= 8_640_000_000_000_000) {
    return new Date(ms).toISOString();
  }
  return String(ms);
}

/**
 * Convert one endpoint to validated integer epoch milliseconds.
 *
 * `where` names the offending value in error messages, for example
 * "busy[3].end", because "invalid timestamp" without a location is useless
 * in a pipeline that just loaded four hundred bookings.
 */
export function toEpochMs(value: unknown, where: string): number {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isNaN(ms)) {
      throw new TimespanError(
        'INVALID_TIMESTAMP',
        `${where} is an invalid Date (its getTime() is NaN). An invalid Date usually means an ` +
          `upstream string failed to parse, and every comparison against NaN is false, which would ` +
          `make this interval silently drop out of every union, intersection, and subtraction. ` +
          `Check the string or timestamp this Date was constructed from before calling timespan-algebra.`
      );
    }
    return ms;
  }

  if (typeof value !== 'number') {
    throw new TimespanError(
      'INVALID_TIMESTAMP',
      `${where} is ${value === null ? 'null' : typeof value} but must be a number of epoch ` +
        `milliseconds or a Date. This library does not parse strings, because "01/02/2026" means a ` +
        `different day in different locales and a scheduling library that guesses the locale will ` +
        `eventually double book someone. Parse the string yourself and pass the result.`
    );
  }

  if (!Number.isFinite(value)) {
    throw new TimespanError(
      'INVALID_TIMESTAMP',
      `${where} is ${String(value)}, which is not a finite number. NaN and Infinity compare in ways ` +
        `that quietly corrupt interval arithmetic (every NaN comparison is false, so a NaN endpoint ` +
        `makes its interval vanish instead of erroring). Find where the value became non finite and ` +
        `fix it there.`
    );
  }

  // WHY integers only: adjacency in this library is exact equality on end
  // and start. Floats defeat that test. A booking that ends at
  // 1767621600000.0000001 no longer touches one that starts at
  // 1767621600000, and the complement walk reports a sub millisecond free
  // slot between them. Fractional epoch milliseconds are almost always a
  // seconds value multiplied by the wrong factor, so we name that likely
  // cause instead of rounding and hoping.
  if (!Number.isInteger(value)) {
    throw new TimespanError(
      'FRACTIONAL_TIMESTAMP',
      `${where} is ${value}, which has a fractional millisecond part. Interval adjacency is decided ` +
        `by exact integer equality, and fractional values make back to back intervals appear to have ` +
        `microscopic gaps that are then reported as free time. A fractional epoch milliseconds value ` +
        `usually means a seconds based timestamp was converted with the wrong factor. Round it ` +
        `deliberately at the source (Math.round, or Date#getTime which is always integral) and pass ` +
        `the integer.`
    );
  }

  if (!Number.isSafeInteger(value)) {
    throw new TimespanError(
      'UNSAFE_TIMESTAMP',
      `${where} is ${value}, which is outside JavaScript's safe integer range. Above ` +
        `Number.MAX_SAFE_INTEGER adjacent integers collide, so two genuinely different instants can ` +
        `compare equal and merge intervals that should not merge. Timestamps this large are never ` +
        `real dates (the range covers roughly 285,000 years of milliseconds); the value is corrupt, ` +
        `so fix the producer rather than passing it through.`
    );
  }

  return value;
}

/**
 * Validate one interval and return it in canonical numeric form.
 *
 * `where` is the caller facing name of this interval, for example
 * "windows[0]" or "busy[7]".
 */
export function normalizeInterval(input: unknown, where: string): Interval {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new TimespanError(
      'NOT_AN_INTERVAL',
      `${where} is ${input === null ? 'null' : Array.isArray(input) ? 'an array' : typeof input} ` +
        `but must be an object with "start" and "end" properties. If you have [start, end] tuples, ` +
        `map them to objects first; accepting both shapes would make a two element tuple ambiguous ` +
        `with an array of two intervals.`
    );
  }

  const record = input as { start?: unknown; end?: unknown };
  if (!('start' in record) || !('end' in record)) {
    const missing = !('start' in record) ? 'start' : 'end';
    throw new TimespanError(
      'NOT_AN_INTERVAL',
      `${where} is missing its "${missing}" property. An interval needs both endpoints; defaulting ` +
        `the missing one (to now, to zero, to the other endpoint) would be a guess about your data ` +
        `that this library refuses to make. Populate both "start" and "end".`
    );
  }

  const start = toEpochMs(record.start, `${where}.start`);
  const end = toEpochMs(record.end, `${where}.end`);

  if (start > end) {
    throw new TimespanError(
      'REVERSED_INTERVAL',
      `${where} runs backwards: start ${describeInstant(start)} is after end ${describeInstant(end)}. ` +
        `Swapping them silently would hide the real defect, which is usually two fields read in the ` +
        `wrong order or a timezone conversion applied to only one endpoint. Fix the producer, or ` +
        `swap explicitly at the call site if reversed order is genuinely expected there.`
    );
  }

  // WHY empty intervals are refused rather than dropped: [t, t) contains no
  // instants, so accepting it and filtering it out later would be harmless
  // to the math. But a zero width interval in booking data is almost never
  // intentional. It is the signature of an inclusive end that was converted
  // by subtracting a unit and then rounding, or of a duration of zero being
  // stored where a cancellation should have deleted the row. Silently
  // discarding it hides that upstream bug; naming it here surfaces it.
  if (start === end) {
    throw new TimespanError(
      'EMPTY_INTERVAL',
      `${where} is empty: start and end are both ${describeInstant(start)}. A half open interval ` +
        `[t, t) contains no instants, so it would vanish from every operation without affecting any ` +
        `result, and passing one is almost always an upstream bug (a zero duration written where a ` +
        `deletion was intended, or an inclusive end conversion that collapsed the interval). If the ` +
        `value came from inclusive end data, convert it with fromInclusiveEnd instead of doing the ` +
        `arithmetic by hand; otherwise filter empty rows out before calling and fix whatever wrote them.`
    );
  }

  return { start, end };
}

/**
 * Validate an array of intervals. Order and overlap are fine here; the
 * algebra canonicalizes. Only per interval validity is enforced.
 */
export function normalizeList(inputs: unknown, label: string): Interval[] {
  if (!Array.isArray(inputs)) {
    throw new TimespanError(
      'NOT_AN_ARRAY',
      `${label} is ${inputs === null ? 'null' : typeof inputs} but must be an array of intervals. ` +
        `If you have a single interval, wrap it in an array literal; accepting a bare object here ` +
        `would make "an interval" and "a list containing one interval" indistinguishable at the ` +
        `type level and misuse would only surface at runtime.`
    );
  }
  const out: Interval[] = [];
  for (let i = 0; i < inputs.length; i++) {
    out.push(normalizeInterval(inputs[i], `${label}[${i}]`));
  }
  return out;
}
