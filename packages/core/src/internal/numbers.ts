/**
 * Type-level decimal comparison and integer checks for literal numeric
 * arguments (`Random.range`, `Random.integer`, `Descriptor` meta ranges,
 * `Runtime.make({ checkpoints })`).
 *
 * Operates on decimal digit strings so arbitrary magnitudes compare in O(digits)
 * without hitting TypeScript's tuple-recursion limit. Dynamic `number` inputs
 * evaluate to `"unknown"` so runtime variables stay allowed where appropriate.
 *
 * @internal
 */

type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
type DigitOrder = "0123456789"

type CompareDigit<A extends string, B extends string> =
  A extends B ? "0"
  : DigitOrder extends `${string}${A}${string}${B}${string}` ? "-1"
  : "1"

type StrLenCompare<A extends string, B extends string> =
  A extends `${string}${infer RA}`
    ? B extends `${string}${infer RB}`
      ? StrLenCompare<RA, RB>
      : "1"
    : B extends "" ? "0" : "-1"

type CompareSameLenDigits<A extends string, B extends string> =
  A extends `${infer DA}${infer RA}`
    ? B extends `${infer DB}${infer RB}`
      ? CompareDigit<DA, DB> extends "0"
        ? CompareSameLenDigits<RA, RB>
        : CompareDigit<DA, DB>
      : "0"
    : "0"

type CompareNonNegInt<A extends string, B extends string> =
  StrLenCompare<A, B> extends "0" ? CompareSameLenDigits<A, B> : StrLenCompare<A, B>

type CompareFrac<A extends string, B extends string> =
  A extends `${infer DA}${infer RA}`
    ? B extends `${infer DB}${infer RB}`
      ? CompareDigit<DA, DB> extends "0"
        ? CompareFrac<RA, RB>
        : CompareDigit<DA, DB>
      : CompareDigit<DA, "0"> extends "0" ? CompareFrac<RA, ""> : "1"
    : B extends `${infer DB}${infer RB}`
      ? CompareDigit<"0", DB> extends "0" ? CompareFrac<"", RB> : "-1"
      : "0"

type SplitDecimal<S extends string> =
  S extends `${infer Int}.${infer Frac}` ? readonly [Int, Frac] : readonly [S, ""]

type CompareNonNegDecimal<A extends string, B extends string> =
  SplitDecimal<A> extends readonly [infer AI extends string, infer AF extends string]
    ? SplitDecimal<B> extends readonly [infer BI extends string, infer BF extends string]
      ? CompareNonNegInt<AI, BI> extends "0"
        ? CompareFrac<AF, BF>
        : CompareNonNegInt<AI, BI>
      : "unknown"
    : "unknown"

type Flip<C> = C extends "-1" ? "1" : C extends "1" ? "-1" : C

type IsUnion<T, Whole = T> = T extends Whole ? [Whole] extends [T] ? false : true : never

type IsScientific<S extends string> = S extends `${string}e${string}` | `${string}E${string}` ? true : false

/** Compares two literal finite numbers: `"-1"` if A < B, `"0"` if A = B, `"1"` if A > B, or `"unknown"` for non-literal/union/scientific numbers. */
export type CompareNum<A extends number, B extends number> =
  number extends A ? "unknown"
  : number extends B ? "unknown"
  : true extends IsUnion<A> | IsUnion<B> ? "unknown"
  : IsScientific<`${A}`> extends true ? "unknown"
  : IsScientific<`${B}`> extends true ? "unknown"
  : `${A}` extends `-${infer AP}`
    ? `${B}` extends `-${infer BP}`
      ? Flip<CompareNonNegDecimal<AP, BP>>
      : "-1"
    : `${B}` extends `-${string}`
      ? "1"
      : CompareNonNegDecimal<`${A}`, `${B}`>

/** `false` for literal non-whole numbers (fractional or negative zero etc.), `true` for whole literals, `"unknown"` for dynamic `number`. */
export type IsWhole<N extends number> =
  number extends N ? "unknown"
  : true extends IsUnion<N> ? "unknown"
  : `${N}` extends `${string}.${string}` | `${string}e${string}` | `${string}E${string}` ? false
  : true

/** Rejects literal `0`, negative, or fractional numbers while allowing dynamic `number` values and positive whole literals. */
export type ValidPositiveWhole<N extends number, Message extends string> =
  number extends N ? N
  : true extends IsUnion<N> ? N
  : `${N}` extends "0" | `-${string}` | `${string}.${string}` | `${string}e${string}` | `${string}E${string}` ? Message
  : N

/** Rejects non-literal `number`, unions, `0`, negative, fractional, scientific, and unsafe (> MAX_SAFE_INTEGER) literals. */
export type ValidLiteralPositiveWhole<N extends number, Message extends string, DynamicMessage extends string = Message> =
  number extends N ? DynamicMessage
  : true extends IsUnion<N> ? DynamicMessage
  : `${N}` extends "0" | `-${string}` | `${string}.${string}` | `${string}e${string}` | `${string}E${string}` ? Message
  : CompareNonNegInt<`${N}`, "9007199254740991"> extends "1" ? Message
  : N

/** `true` when `N` is a single literal finite decimal number (not `number`, union, or scientific notation). */
export type IsLiteralDecimal<N extends number> =
  number extends N ? false
  : true extends IsUnion<N> ? false
  : IsScientific<`${N}`> extends true ? false
  : true

/** `true` when `N` is a literal integer with |N| <= 4503599627370495 (so any pair's span fits in MAX_SAFE_INTEGER). */
export type IsSafeSpanInteger<N extends number> =
  IsWhole<N> extends true
    ? (`${N}` extends `-${infer Abs}` ? CompareNonNegInt<Abs, "4503599627370495"> : CompareNonNegInt<`${N}`, "4503599627370495">) extends "1"
      ? false
      : true
    : false

// Keep Digit referenced for clarity.
export type _Digit = Digit
