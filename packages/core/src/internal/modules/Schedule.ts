/**
 * Implementation of the public `Schedule` module. `src/Schedule.ts` re-exports
 * its types, and only the values that have no `Game.*` twin.
 */
import type { Condition, ConditionNeedsFromConditions, StateMachine } from "./Machine.ts"
import * as Requirement from "../../Requirement.ts"
import type { Schema } from "../../Schema.ts"
import type { FailureOf as SystemFailureOf, SystemDefinition, SystemFailure, ThisTick } from "./System.ts"

/** The `applyDeferred()` marker step. */
export interface ApplyDeferredStep {
  readonly kind: "applyDeferred"
}

/** The `applyStateTransitions(...)` marker step, with the bundle whose transition schedules it runs. */
export interface ApplyStateTransitionsStep<
  out Bundle extends TransitionBundleDefinition<any, any, any, any, any, any> | undefined = undefined,
  out Root = unknown
> {
  readonly kind: "applyStateTransitions"
  readonly bundle?: Bundle
  readonly __schemaRoot?: Root | undefined
}

/** A marker step: where queued work is applied. */
export type ScheduleMarkerStep =
  | ApplyDeferredStep
  | ApplyStateTransitionsStep<any, any>

type AnySystem = SystemDefinition<any, any, any, any, any>

/** One step of a flattened schedule: a system or a marker. */
export type ScheduleStep = AnySystem | ScheduleMarkerStep

/**
 * What a schedule carries for `thisTick` checks: its entries in order, and
 * whether any of them has a `Game.System.thisTick` read. Building a schedule
 * computes only the flag; `runtime.tick(...)` walks the entries, and only
 * when some read exists. Schedules never report order errors themselves.
 *
 * `ScheduleOrder`'s defaults claim no `thisTick` reads: `Schema.BoundSchedule`
 * (an annotation) uses it, so a schedule with a read cannot be widened into
 * one and lose its check. Schedule types default to `AnyScheduleOrder`, and a
 * schedule whose order was erased that way fails at `tick` as "not
 * statically known", never silently.
 */
export interface ScheduleOrder<
  out Entries extends ReadonlyArray<unknown> = ReadonlyArray<unknown>,
  out Reads extends boolean = false
> {
  readonly entries: Entries
  readonly reads: Reads
}

/** Accepts a schedule with any order summary (constraint positions only). */
export type AnyScheduleOrder = ScheduleOrder<ReadonlyArray<unknown>, boolean>

/**
 * One `thisTick` read whose writers do not all run earlier in the tick, as
 * found at runtime by `tryTick` and the `this-tick-order` lint. `message` is
 * the same text `runtime.tick(...)` reports at compile time.
 */
export interface OrderIssue {
  /**
   * `lateWriter`: the writer runs after the reader. `unflushedWriter`: a
   * command writer runs before a query reader with no `applyDeferred()` in
   * between.
   */
  readonly kind: "lateWriter" | "unflushedWriter"
  readonly reader: string
  /** The event or resource name, or `queries.<slot>` for a query read. */
  readonly data: string
  /** The writer at fault. */
  readonly writer: string
  readonly message: string
}

/** The message reported when the order of a tick cannot be known statically. */
export type UnknownOrderError =
  "the order of this tick is not statically known (a schedule or tick argument spread from a widened array) and it contains Game.System.thisTick reads: list the systems and schedules as literal arguments or an `as const` tuple"

/** Plugin systems with an erased spec (`any`) take part in no order check. */
type IsErased<T> = 0 extends 1 & T ? true : false

type SpecAccessValues<Spec> =
  Spec extends { readonly events: unknown; readonly resources: unknown }
    ? Spec["events"][keyof Spec["events"]] | Spec["resources"][keyof Spec["resources"]]
    : never

type SpecQueryValues<Spec> =
  Spec extends { readonly queries: unknown } ? Spec["queries"][keyof Spec["queries"]] : never

type CarriedOrder<Entry> =
  "__order" extends keyof Entry
    ? Entry extends { readonly __order?: (_: never) => infer Order extends AnyScheduleOrder } ? Order : never
    : never

/** The order an entry carries: a schedule's, or the bundle of an `applyStateTransitions(...)` step. */
type OrderOf<Entry> =
  Entry extends { readonly kind: "applyStateTransitions"; readonly bundle?: unknown }
    ? CarriedOrder<NonNullable<Entry["bundle"]>>
    : CarriedOrder<Entry>

/**
 * Whether one entry has a `thisTick` read: a cheap flag, computed once per
 * schedule. `"unknown"` is a nested schedule whose type was widened.
 */
type EntryHasReads<Entry> =
  Entry extends { readonly spec: unknown }
    ? IsErased<Entry["spec"]> extends true ? "no"
      : [Extract<SpecAccessValues<Entry["spec"]> | SpecQueryValues<Entry["spec"]>, ThisTick>] extends [never] ? "no" : "yes"
    : OrderOf<Entry>["reads"] extends infer Reads
      ? boolean extends Reads ? "unknown" : Reads extends true ? "yes" : "no"
      : "no"

/** `true` when some entry reads `thisTick`, `boolean` when that cannot be known. */
type HasReads<Entries extends ReadonlyArray<unknown>> =
  EntryHasReads<Entries[number]> extends infer Flags
    ? "unknown" extends Flags ? boolean : "yes" extends Flags ? true : false
    : false

/** The order summary of entries run in this order. */
export type CompositionOrder<Entries extends ReadonlyArray<unknown>> = ScheduleOrder<Entries, HasReads<Entries>>

// The detailed check below runs only from `TickOrderErrors`, for ticks with a
// read. It walks the schedule tree in a single tail-recursive pass using
// indexed tuple access (`Entries[Idx]`) and flat string-union short-circuit
// filters (`PendingDataTags`, `PendingQueryNames`, `UnflushedNames`). All
// system checks use indexed property access rather than object-pattern `infer`
// so `SystemRun`/`SystemContext` is never instantiated.

/** Lightweight structural constraint for a system step without touching `run` (`SystemContext`). */
type SystemShape = {
  readonly name: string
  readonly spec: {
    readonly queries: unknown
    readonly resources: unknown
    readonly events: unknown
    readonly commands: unknown
  }
}

/** An event or resource read, tagged with `${kind}:${name}` for fast write matching. */
interface DataRead<Tag extends string, Key extends string, Reader extends string, ReaderSystem> {
  readonly tag: Tag
  readonly key: Key
  readonly reader: Reader
  /** The reader itself: systems may share a display name, so writers are told apart by type. */
  readonly readerSystem: ReaderSystem
}

/**
 * A query read: the components its matches must have (`Required`), and every
 * component it names (`Named`: selection slots, optional ones included,
 * `with`, `without`, and filters).
 */
interface QueryRead<Slot extends string, Required extends string, Named extends string, Reader extends string, ReaderSystem> {
  readonly slot: Slot
  readonly required: Required
  readonly named: Named
  readonly reader: Reader
  readonly readerSystem: ReaderSystem
}

/** Compact summary of one command-writing system carried in `Unflushed`. */
type CommandWriter<WriterName extends string, Spawns extends string, Changes extends string, WriterSystem> =
  readonly [WriterName, Spawns, Changes, WriterSystem]

type Names<D> = D extends { readonly name: string } ? D["name"] : never

type DescriptorsOf<Access> =
  Access extends { readonly descriptor: unknown } ? Access["descriptor"]
  // A Query.anyOf filter names the components of its member filters.
  : Access extends { readonly kind: "anyOf"; readonly filters: ReadonlyArray<unknown> } ? DescriptorsOf<Access["filters"][number]>
  : never

/** Every system an entry runs, nested schedules and transition bundles included, as a union. */
export type SystemsIn<Entry> =
  Entry extends { readonly spec: unknown } ? Entry
  : OrderOf<Entry> extends infer Order extends AnyScheduleOrder
    ? [Order] extends [never] ? never : SystemsIn<Order["entries"][number]>
    : never

/** Every step entry inside `Entry`, walking recursively into nested schedules (not into transition bundles). */
export type EntriesIn<Entry> =
  Entry extends { readonly kind: "schedule"; readonly __order?: (_: never) => infer Order extends AnyScheduleOrder }
    ? Entry | EntriesIn<Order["entries"][number]>
    : Entry

type ConcreteNames<S extends string> =
  S extends unknown ? ({} extends { [K in S]: 1 } ? never : S) : never

type EntrySystemNames<Entry> =
  Entry extends { readonly name: string }
    ? (string extends Entry["name"] ? never : Entry["name"])
    : Entry extends { readonly kind: "schedule"; readonly __order?: (_: never) => { readonly entries: ReadonlyArray<infer Sub> } }
      ? EntrySystemNames<Sub>
      : never

type NameGroups<Entries extends ReadonlyArray<unknown>> = {
  readonly [K in keyof Entries]: EntrySystemNames<Entries[K]>
}

type Dup4<A extends string, B extends string, C extends string, D extends string> =
  Extract<A, B> | Extract<C, D> | Extract<A | B, C | D>

type Dup8<
  A extends string, B extends string, C extends string, D extends string,
  E extends string, F extends string, G extends string, H extends string
> = Dup4<A, B, C, D> | Dup4<E, F, G, H> | Extract<A | B | C | D, E | F | G | H>

type DuplicateInGroups<
  Groups extends ReadonlyArray<string>,
  Seen extends string = never,
  Found extends string = never
> = Groups extends readonly [
  infer A extends string, infer B extends string, infer C extends string, infer D extends string,
  infer E extends string, infer F extends string, infer G extends string, infer H extends string,
  ...infer Tail extends ReadonlyArray<string>
]
  ? DuplicateInGroups<
      Tail,
      Seen | A | B | C | D | E | F | G | H,
      Found | Dup8<A, B, C, D, E, F, G, H> | Extract<A | B | C | D | E | F | G | H, Seen>
    >
  : Groups extends readonly [infer Head extends string, ...infer Tail extends ReadonlyArray<string>]
    ? DuplicateInGroups<Tail, Seen | Head, Found | Extract<Head, Seen>>
    : ConcreteNames<Found>

type SameSystemInSeen<Candidate extends { readonly name: string }, Seen> =
  Seen extends { readonly name: string }
    ? Candidate["name"] extends Seen["name"]
      ? SameSystem<Candidate, Seen> extends true ? Candidate["name"] : never
      : never
    : never

/** Slow path, evaluated ONLY when two entries share a concrete name: distinguishes two systems sharing a display name from the same system listed twice. */
type ConfirmDuplicateSystem<
  Entries extends ReadonlyArray<unknown>,
  Names extends string,
  Seen = never,
  Found extends string = never
> = Entries extends readonly [infer Head, ...infer Tail]
  ? Head extends { readonly name: string; readonly spec: unknown }
    ? Head["name"] extends Names
      ? ConfirmDuplicateSystem<Tail, Names, Seen | Head, Found | SameSystemInSeen<Head, Seen>>
      : ConfirmDuplicateSystem<Tail, Names, Seen, Found>
    : Head extends { readonly kind: "schedule"; readonly __order?: (_: never) => infer Order extends AnyScheduleOrder }
      ? number extends Order["entries"]["length"]
        ? ConfirmDuplicateSystem<Tail, Names, Seen, Found>
        : ConfirmDuplicateSystem<[...Order["entries"], ...Tail], Names, Seen, Found>
      : ConfirmDuplicateSystem<Tail, Names, Seen, Found>
  : Found

/** Rejects schedules that list the same system twice (including across nested schedules). */
export type ValidateUniqueScheduleSystems<Entries extends ReadonlyArray<unknown>> =
  number extends NoInfer<Entries>["length"] ? unknown
  : DuplicateInGroups<NameGroups<NoInfer<Entries>>> extends infer Dup extends string
    ? [Dup] extends [never] ? unknown
      : ConfirmDuplicateSystem<NoInfer<Entries>, Dup> extends infer Confirmed extends string
        ? [Confirmed] extends [never] ? unknown
          : { readonly __fixSchedule__: `duplicate system step: ${Confirmed} is listed twice in this schedule; keep each system once` }
        : unknown
    : unknown

type QueryReadOf<Slot extends string, Q, Reader extends string, ReaderSystem> =
  Q extends { readonly selection: unknown; readonly with: ReadonlyArray<unknown>; readonly without: ReadonlyArray<unknown>; readonly filters: ReadonlyArray<unknown> }
    ? QueryRead<
        Slot,
        Names<{ readonly [K in keyof Q["selection"]]: Q["selection"][K] extends { readonly mode: "read" | "write"; readonly descriptor: unknown } ? Q["selection"][K]["descriptor"] : never }[keyof Q["selection"]] | Q["with"][number]>,
        Names<DescriptorsOf<Q["selection"][keyof Q["selection"]]> | Q["with"][number] | Q["without"][number] | DescriptorsOf<Q["filters"][number]>>,
        Reader,
        ReaderSystem
      >
    : never

/** Event/resource `thisTick` reads of one system. */
type SystemDataReads<Sys extends SystemShape> =
  [keyof Sys["spec"]["events"] | keyof Sys["spec"]["resources"]] extends [never] ? never
  : Extract<Sys["spec"]["events"][keyof Sys["spec"]["events"]] | Sys["spec"]["resources"][keyof Sys["spec"]["resources"]], ThisTick> extends infer Access
    ? Access extends { readonly descriptor: { readonly kind: string; readonly name: string } }
      ? DataRead<`${Access["descriptor"]["kind"]}:${Access["descriptor"]["name"]}`, Access["descriptor"]["name"], Sys["name"], Sys>
      : never
    : never

/** Query `thisTick` reads of one system. */
type SystemQueryReads<Sys extends SystemShape> =
  [keyof Sys["spec"]["queries"]] extends [never] ? never
  : { readonly [K in keyof Sys["spec"]["queries"] & string]: Sys["spec"]["queries"][K] extends ThisTick ? QueryReadOf<K, Sys["spec"]["queries"][K], Sys["name"], Sys> : never }[keyof Sys["spec"]["queries"] & string]

/** `${kind}:${name}` tags of every event/resource a system writes. */
type DataWriteTags<Access> =
  Access extends { readonly mode: "write"; readonly descriptor: { readonly kind: string; readonly name: string } }
    ? `${Access["descriptor"]["kind"]}:${Access["descriptor"]["name"]}`
    : never

type SystemDataWrites<Sys extends SystemShape> =
  [keyof Sys["spec"]["events"] | keyof Sys["spec"]["resources"]] extends [never] ? never
  : DataWriteTags<Sys["spec"]["events"][keyof Sys["spec"]["events"]] | Sys["spec"]["resources"][keyof Sys["spec"]["resources"]]>

type CommandPermsOf<Cmd> =
  Cmd extends { readonly __permissions?: (_: never) => ReadonlyArray<unknown> }
    ? NonNullable<Cmd["__permissions"]> extends ((_: never) => infer Perms)
      ? Perms extends readonly [unknown, unknown, unknown, ...Array<unknown>] ? Perms : never
      : never
    : never

/** Compact command writer summary of one system, or `never` when it declares no spawns/inserts/removes. */
type SystemCommandWriter<Sys extends SystemShape> =
  CommandPermsOf<Sys["spec"]["commands"]> extends infer Perms extends readonly [unknown, unknown, unknown, ...Array<unknown>]
    ? [Perms] extends [never] ? never
      : [Perms[0] | Perms[1] | Perms[2]] extends [never] ? never
        : CommandWriter<Sys["name"], Names<Perms[0]>, Names<Perms[1] | Perms[2]>, Sys>
    : never

/** Whether two system types are the same system (mutually assignable): a shared display name is not enough. */
type SameSystem<A, B> = [A] extends [B] ? [B] extends [A] ? true : false : false

/** Whether `Writer` is a different system than `ReaderSystem`, checking names first to avoid structural checks. */
type DifferentSystem<WriterName extends string, ReaderName extends string, Writer, ReaderSystem> =
  ReaderName extends WriterName
    ? SameSystem<Writer, ReaderSystem> extends true ? false : true
    : true

type RawOrderError =
  | readonly ["d", string, string, string]
  | readonly ["q", string, string, string]
  | readonly ["u", string, string, string]

type FormatDataOne<Reader extends string, Key extends string, Writer extends string> =
  `${Reader} needs ${Key} from this tick, but its writer ${Writer} runs after it: move ${Writer} before ${Reader}, or read ${Key} without thisTick`

type FormatOrderErrors<Raw, All = Raw> =
  Raw extends readonly ["d", infer Reader extends string, infer Key extends string, string]
    ? FormatDataOne<Reader, Key, Extract<All, readonly ["d", Reader, Key, string]>[3]>
  : Raw extends readonly ["q", infer WriterName extends string, infer Reader extends string, infer Slot extends string]
    ? `${WriterName} queues commands that ${Reader} needs this tick (queries.${Slot}), but it runs after ${Reader}: move ${WriterName} before the applyDeferred() that precedes ${Reader}, or read queries.${Slot} without thisTick`
  : Raw extends readonly ["u", infer Reader extends string, infer Slot extends string, infer WriterName extends string]
    ? `${Reader} needs this tick's commands for queries.${Slot}, but ${WriterName} queues them with no applyDeferred() in between: add Game.Schedule.applyDeferred() after ${WriterName}`
  : never

type LateDataErrors<PendingData, PendingDataTags extends string, WriteTags extends string, WriterName extends string, Writer> =
  [Extract<WriteTags, PendingDataTags>] extends [never] ? never
  : Extract<PendingData, { readonly tag: WriteTags }> extends infer Matched
    ? Matched extends DataRead<any, any, any, any>
      ? DifferentSystem<WriterName, Matched["reader"], Writer, Matched["readerSystem"]> extends true
        ? readonly ["d", Matched["reader"], Matched["key"], WriterName]
        : never
      : never
    : never

type CommandAffectsQuery<Spawns extends string, Changes extends string, Required extends string, Named extends string> =
  [Extract<Changes, Named>] extends [never]
    ? [Spawns] extends [never] ? false
      : [Exclude<Required, Spawns>] extends [never] ? true : false
    : true

type LateQueryErrors<PendingQueries, PendingQueryNames extends string, CmdWriter> =
  [PendingQueryNames] extends [never] ? never
  : CmdWriter extends CommandWriter<infer WriterName, infer Spawns, infer Changes, infer Writer>
    ? [Extract<Spawns | Changes, PendingQueryNames>] extends [never] ? never
      : PendingQueries extends QueryRead<any, any, any, any, any>
        ? [Extract<Spawns | Changes, PendingQueries["named"]>] extends [never] ? never
          : CommandAffectsQuery<Spawns, Changes, PendingQueries["required"], PendingQueries["named"]> extends true
            ? DifferentSystem<WriterName, PendingQueries["reader"], Writer, PendingQueries["readerSystem"]> extends true
              ? readonly ["q", WriterName, PendingQueries["reader"], PendingQueries["slot"]]
              : never
            : never
        : never
    : never

type UnflushedQueryErrors<QReads, Unflushed, UnflushedNames extends string> =
  [UnflushedNames] extends [never] ? never
  : QReads extends QueryRead<any, any, any, any, any>
    ? [Extract<QReads["named"], UnflushedNames>] extends [never] ? never
      : Unflushed extends CommandWriter<infer WriterName, infer Spawns, infer Changes, infer Writer>
        ? [Extract<Spawns | Changes, QReads["named"]>] extends [never] ? never
          : CommandAffectsQuery<Spawns, Changes, QReads["required"], QReads["named"]> extends true
            ? DifferentSystem<WriterName, QReads["reader"], Writer, QReads["readerSystem"]> extends true
              ? readonly ["u", QReads["reader"], QReads["slot"], WriterName]
              : never
            : never
        : never
    : never

/**
 * Some level of the entries is a widened array that may contain a read.
 * `MayRead` is the flag carried by the schedule holding them: a widened array
 * no longer shows its elements, so the flag decides (`boolean`: unknown).
 */
type UnknownIn<Entries extends ReadonlyArray<unknown>, MayRead extends boolean> =
  Entries extends unknown ? UnknownInOne<Entries, MayRead> : never

type UnknownInOne<Entries extends ReadonlyArray<unknown>, MayRead extends boolean> =
  number extends Entries["length"]
    ? [MayRead] extends [false] ? never : UnknownOrderError
    : NestedOrders<Entries[number]> extends infer Order
      ? Order extends AnyScheduleOrder ? UnknownIn<Order["entries"], Order["reads"]> : never
      : never

type NestedOrders<Entry> = Entry extends { readonly spec: unknown } ? never : OrderOf<Entry>

type DataReadTag<R> = R extends { readonly tag: string } ? R["tag"] : never
type QueryReadNamed<R> = R extends { readonly named: string } ? R["named"] : never
type WriterTouched<W> = W extends readonly [unknown, string, string, unknown] ? W[1] | W[2] : never

/** O(1) numeric index lookup table (0..511 -> 1..512) so walking tuples avoids slicing and string math. */
type NextNum = readonly [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32,
  33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64,
  65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96,
  97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128,
  129, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 141, 142, 143, 144, 145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 157, 158, 159, 160,
  161, 162, 163, 164, 165, 166, 167, 168, 169, 170, 171, 172, 173, 174, 175, 176, 177, 178, 179, 180, 181, 182, 183, 184, 185, 186, 187, 188, 189, 190, 191, 192,
  193, 194, 195, 196, 197, 198, 199, 200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 212, 213, 214, 215, 216, 217, 218, 219, 220, 221, 222, 223, 224,
  225, 226, 227, 228, 229, 230, 231, 232, 233, 234, 235, 236, 237, 238, 239, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255, 256,
  257, 258, 259, 260, 261, 262, 263, 264, 265, 266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 279, 280, 281, 282, 283, 284, 285, 286, 287, 288,
  289, 290, 291, 292, 293, 294, 295, 296, 297, 298, 299, 300, 301, 302, 303, 304, 305, 306, 307, 308, 309, 310, 311, 312, 313, 314, 315, 316, 317, 318, 319, 320,
  321, 322, 323, 324, 325, 326, 327, 328, 329, 330, 331, 332, 333, 334, 335, 336, 337, 338, 339, 340, 341, 342, 343, 344, 345, 346, 347, 348, 349, 350, 351, 352,
  353, 354, 355, 356, 357, 358, 359, 360, 361, 362, 363, 364, 365, 366, 367, 368, 369, 370, 371, 372, 373, 374, 375, 376, 377, 378, 379, 380, 381, 382, 383, 384,
  385, 386, 387, 388, 389, 390, 391, 392, 393, 394, 395, 396, 397, 398, 399, 400, 401, 402, 403, 404, 405, 406, 407, 408, 409, 410, 411, 412, 413, 414, 415, 416,
  417, 418, 419, 420, 421, 422, 423, 424, 425, 426, 427, 428, 429, 430, 431, 432, 433, 434, 435, 436, 437, 438, 439, 440, 441, 442, 443, 444, 445, 446, 447, 448,
  449, 450, 451, 452, 453, 454, 455, 456, 457, 458, 459, 460, 461, 462, 463, 464, 465, 466, 467, 468, 469, 470, 471, 472, 473, 474, 475, 476, 477, 478, 479, 480,
  481, 482, 483, 484, 485, 486, 487, 488, 489, 490, 491, 492, 493, 494, 495, 496, 497, 498, 499, 500, 501, 502, 503, 504, 505, 506, 507, 508, 509, 510, 511, 512
]

type WalkFrame = readonly [ReadonlyArray<unknown>, number]

type PopWalk<
  Stack extends ReadonlyArray<WalkFrame>,
  PendingData,
  PendingDataTags extends string,
  PendingQueries,
  PendingQueryNames extends string,
  Unflushed,
  UnflushedNames extends string,
  Errors extends RawOrderError
> = Stack extends readonly [readonly [infer Entries extends ReadonlyArray<unknown>, infer Idx extends number], ...infer Rest extends ReadonlyArray<WalkFrame>]
  ? WalkAt<Entries, Idx, Rest, PendingData, PendingDataTags, PendingQueries, PendingQueryNames, Unflushed, UnflushedNames, Errors>
  : [Errors] extends [never] ? never : FormatOrderErrors<Errors>

type WalkAt<
  Entries extends ReadonlyArray<unknown>,
  Idx extends number,
  Stack extends ReadonlyArray<WalkFrame>,
  PendingData = never,
  PendingDataTags extends string = never,
  PendingQueries = never,
  PendingQueryNames extends string = never,
  Unflushed = never,
  UnflushedNames extends string = never,
  Errors extends RawOrderError = never
> = Idx extends Entries["length"]
  ? PopWalk<Stack, PendingData, PendingDataTags, PendingQueries, PendingQueryNames, Unflushed, UnflushedNames, Errors>
  : Entries[Idx] extends SystemShape
    ? IsErased<Entries[Idx]["spec"]> extends true
      ? WalkAt<Entries, NextNum[Idx], Stack, PendingData, PendingDataTags, PendingQueries, PendingQueryNames, Unflushed, UnflushedNames, Errors>
      : SystemCommandWriter<Entries[Idx]> extends infer CmdWriter
        ? SystemQueryReads<Entries[Idx]> extends infer QReads
          ? SystemDataReads<Entries[Idx]> extends infer DReads
            ? WalkAt<
                Entries,
                NextNum[Idx],
                Stack,
                [DReads] extends [never] ? PendingData : PendingData | DReads,
                [DReads] extends [never] ? PendingDataTags : PendingDataTags | DataReadTag<DReads>,
                [QReads] extends [never] ? PendingQueries : PendingQueries | QReads,
                [QReads] extends [never] ? PendingQueryNames : PendingQueryNames | QueryReadNamed<QReads>,
                [CmdWriter] extends [never] ? Unflushed : Unflushed | CmdWriter,
                [CmdWriter] extends [never] ? UnflushedNames : UnflushedNames | WriterTouched<CmdWriter>,
                | Errors
                | ([PendingDataTags] extends [never] ? never : LateDataErrors<PendingData, PendingDataTags, SystemDataWrites<Entries[Idx]>, Entries[Idx]["name"], Entries[Idx]>)
                | ([CmdWriter] extends [never] ? never : LateQueryErrors<PendingQueries, PendingQueryNames, CmdWriter>)
                | ([QReads] extends [never] ? never : UnflushedQueryErrors<QReads, Unflushed, UnflushedNames>)
              >
            : never
          : never
        : never
    : Entries[Idx] extends ApplyDeferredStep
      ? WalkAt<Entries, NextNum[Idx], Stack, PendingData, PendingDataTags, PendingQueries, PendingQueryNames, never, never, Errors>
      : Entries[Idx] extends { readonly kind: "applyStateTransitions" }
        ? OrderOf<Entries[Idx]> extends infer Order extends AnyScheduleOrder
          ? [Order] extends [never]
            ? WalkAt<Entries, NextNum[Idx], Stack, PendingData, PendingDataTags, PendingQueries, PendingQueryNames, never, never, Errors>
            : WalkAt<Order["entries"], 0, readonly [readonly [Entries, NextNum[Idx]], ...Stack], PendingData, PendingDataTags, PendingQueries, PendingQueryNames, never, never, Errors>
          : WalkAt<Entries, NextNum[Idx], Stack, PendingData, PendingDataTags, PendingQueries, PendingQueryNames, never, never, Errors>
        : OrderOf<Entries[Idx]> extends infer Order extends AnyScheduleOrder
          ? [Order] extends [never]
            ? WalkAt<Entries, NextNum[Idx], Stack, PendingData, PendingDataTags, PendingQueries, PendingQueryNames, Unflushed, UnflushedNames, Errors>
            : WalkAt<Order["entries"], 0, readonly [readonly [Entries, NextNum[Idx]], ...Stack], PendingData, PendingDataTags, PendingQueries, PendingQueryNames, Unflushed, UnflushedNames, Errors>
          : WalkAt<Entries, NextNum[Idx], Stack, PendingData, PendingDataTags, PendingQueries, PendingQueryNames, Unflushed, UnflushedNames, Errors>

type CheckTick<Schedules extends ReadonlyArray<unknown>> =
  [UnknownIn<Schedules, HasReads<Schedules>>] extends [never]
    ? Schedules extends ReadonlyArray<unknown> ? WalkAt<Schedules, 0, readonly []> : never
    : UnknownOrderError

/**
 * Every `thisTick` error of one `runtime.tick(...)` call over its arguments
 * in order: writers that run after their reader, command writers with no
 * `applyDeferred()` before a query reader, and a call whose order is not
 * statically known. Free when nothing has a read.
 */
export type TickOrderErrors<Schedules extends ReadonlyArray<unknown>> =
  HasReads<Schedules> extends false ? never : CheckTick<Schedules>

/**
 * An input service: one value per call, such as a keyboard's actions this
 * step. A schedule that is replayed (`Replay.recorder`) or rewound
 * (`runtime.checkpoint`) takes its input from services of this shape, so
 * the host can hand it the same input again; every other service it uses
 * must be plain data.
 */
export interface Source<Data> {
  readonly snapshot: () => Data
}

/**
 * Whether a type is plain data (what JSON keeps): no functions, maps, sets,
 * or class instances with methods. Recursive types are checked once.
 */
export type IsPlain<T> = false extends PlainMember<T, never> ? false : true

// Checks one member of a union at a time (the conditional distributes), so a
// recursive type is recognised when it comes back (`Seen`).
type PlainMember<T, Seen> =
  T extends string | number | boolean | null | undefined ? true
  : [T] extends [Seen] ? true
  : T extends (...args: ReadonlyArray<never>) => unknown ? false
  : T extends ReadonlyArray<infer Element> ? PlainMember<Element, Seen | T>
  : T extends object ? PlainField<T, keyof T, Seen | T>
  : false

type PlainField<T, K extends keyof T, Seen> = K extends keyof T ? PlainMember<T[K], Seen> : never

/** Transition schedules grouped by `transitions(...)`, run by the `applyStateTransitions(bundle)` they are passed to. */
export interface TransitionBundleDefinition<
  S extends Schema.Any = Schema.Any,
  out Entries extends ReadonlyArray<StateMachine.AnyTransitionSchedule<S, any>> = ReadonlyArray<StateMachine.AnyTransitionSchedule<S, any>>,
  out Needs extends Requirement.Requirement = Requirement.Requirement,
  out Root = unknown,
  out CarriedNeeds extends Requirement.Requirement = Needs,
  out Failure extends SystemFailure = never,
  out Order extends AnyScheduleOrder = AnyScheduleOrder
> {
  readonly kind: "transitionBundle"
  readonly entries: Entries
  readonly requirements: ReadonlyArray<CarriedNeeds>
  readonly __failure?: (_: never) => Failure
  /**
   * The bundle's schedules in order, for `Game.System.thisTick` checks: they
   * count at the position of the `applyStateTransitions(...)` step that
   * applies the bundle, as if every one of them runs.
   */
  readonly __order?: (_: never) => Order
  readonly __schemaRoot?: Root | undefined
}

/** A built schedule, ready for `runtime.tick(...)`: its flattened steps, systems, and carried requirements. */
export interface ExecutableScheduleDefinition<
  S extends Schema.Any,
  out Needs extends Requirement.Requirement = Requirement.Requirement,
  out Root = unknown,
  out CarriedNeeds extends Requirement.Requirement = Needs,
  out Failure extends SystemFailure = never,
  // Any order by default, so a pattern that names five parameters (`infer S, any, ...`) matches every schedule.
  out Order extends AnyScheduleOrder = AnyScheduleOrder
> {
  /**
   * What a transition schedule passed in its place does not fit: the message
   * names the fix. No schedule has it. Declared first, so the compiler
   * reports it before any other property.
   */
  readonly transition?: "onEnter, onExit, and onTransition schedules run when their machine changes state: bundle them with Game.Schedule.transitions(...) and pass that to Game.Schedule.applyStateTransitions(...) in a schedule you tick"
  readonly kind: "schedule"
  readonly steps: ReadonlyArray<ScheduleStep>
  readonly systems: ReadonlyArray<AnySystem>
  readonly schema: S
  readonly requirements: ReadonlyArray<CarriedNeeds>
  readonly __failure?: (_: never) => Failure
  /** Writes, `thisTick` reads, and order errors, checked by `runtime.tick(...)`. */
  readonly __order?: (_: never) => Order
  readonly __schemaRoot?: Root | undefined
}

/** Alias of {@link ExecutableScheduleDefinition}. */
export type ScheduleDefinition<
  S extends Schema.Any,
  Needs extends Requirement.Requirement = Requirement.Requirement,
  Root = unknown,
  CarriedNeeds extends Requirement.Requirement = Needs,
  Failure extends SystemFailure = never,
  Order extends AnyScheduleOrder = AnyScheduleOrder
> = ExecutableScheduleDefinition<S, Needs, Root, CarriedNeeds, Failure, Order>

/** Type-level helpers for schedules. */
export namespace Schedule {
  /**
   * Any built schedule of schema `S`, whatever its order; what
   * `Game.Schedule(...)` returns, before `runtime.tick(...)` checks it.
   */
  export type Definition<
    S extends Schema.Any,
    Needs extends Requirement.Requirement = Requirement.Requirement,
    Root = unknown,
    CarriedNeeds extends Requirement.Requirement = Needs,
    Failure extends SystemFailure = never
  > = ScheduleDefinition<S, Needs, Root, CarriedNeeds, Failure>
  /** A marker step (`applyDeferred()`, `applyStateTransitions(...)`). */
  export type Step = ScheduleStep
  /** The transition schedules `Game.Schedule.transitions(...)` bundles for one `applyStateTransitions(...)`. */
  export type TransitionBundle<
    S extends Schema.Any,
    Entries extends ReadonlyArray<StateMachine.AnyTransitionSchedule<S, any>> = ReadonlyArray<StateMachine.AnyTransitionSchedule<S, any>>,
    Needs extends Requirement.Requirement = Requirement.Requirement,
    Root = unknown,
    CarriedNeeds extends Requirement.Requirement = Needs,
    Failure extends SystemFailure = never
  > = TransitionBundleDefinition<S, Entries, Needs, Root, CarriedNeeds, Failure>
}

/**
 * Anything a schedule can contain: systems, marker steps, and other schedules
 * (which are flattened in place).
 */
export type ScheduleEntry =
  | ScheduleStep
  | ScheduleDefinition<any, any, any, any, any>

type EntrySchema<Entry> =
  Entry extends { readonly schema: infer S extends Schema.Any } ? S
  : Entry extends SystemDefinition<infer Spec, any, any, any, any> ? Spec["schema"]
  : never

type MarkerNeeds<Step> =
  Step extends ApplyStateTransitionsStep<infer Bundle, any>
    ? Requirement.Of<NonNullable<Bundle>>
    : never

type EntryNeeds<Entry> = Requirement.Of<Entry> | MarkerNeeds<Entry>

type CarriedFailure<Entry> =
  "__failure" extends keyof Entry
    ? Entry extends { readonly __failure?: (_: never) => infer Failure extends SystemFailure }
      ? Failure
      : never
    : never

/** Extracts the expected failure union carried by a built schedule value. */
export type FailureOf<Value> = CarriedFailure<Value>

type MarkerFailure<Step> =
  Step extends ApplyStateTransitionsStep<infer Bundle, any>
    ? CarriedFailure<NonNullable<Bundle>>
    : never

/** Extracts the normalized expected failure carried by one schedule entry. */
export type EntryFailure<Entry> =
  Entry extends AnySystem ? SystemFailureOf<Entry>
  : MarkerFailure<Entry> | CarriedFailure<Entry>

/** Failure union for one authored schedule plan. */
export type CompositionFailure<Entries extends ReadonlyArray<ScheduleEntry>> =
  EntryFailure<Entries[number]>

/**
 * The requirements (services, resources, machines) a schedule of `Entries`
 * needs: every entry's, nested schedules included. Hovers on a built
 * schedule show it; `runtime.tick(...)` checks it against what the runtime
 * provides.
 */
export type CompositionExactRequirements<Entries extends ReadonlyArray<ScheduleEntry>> =
  EntryNeeds<Entries[number]>

/**
 * The schedule built by `Game.Schedule(...entries)`: the entries'
 * requirements, failures, and order, carried for `runtime.tick(...)`.
 * Hovers show it; name a schedule with `const update = Game.Schedule(...)`,
 * never with this type.
 */
export type AnonymousScheduleBuildFor<
  S extends Schema.Any,
  Entries extends ReadonlyArray<ScheduleEntry>,
  Root = unknown
> = ScheduleDefinition<
  S,
  CompositionExactRequirements<Entries>,
  Root,
  CompositionExactRequirements<Entries>,
  CompositionFailure<Entries>,
  CompositionOrder<Entries>
>

/**
 * The schedule built by `when(conditions, ...entries)`: the entries' needs
 * plus the machines the conditions read.
 */
export type ConditionalScheduleBuildFor<
  S extends Schema.Any,
  Conditions extends ReadonlyArray<Condition>,
  Entries extends ReadonlyArray<ScheduleEntry>,
  Root = unknown
> = ScheduleDefinition<
  S,
  CompositionExactRequirements<Entries> | ConditionNeedsFromConditions<Conditions>,
  Root,
  CompositionExactRequirements<Entries> | ConditionNeedsFromConditions<Conditions>,
  CompositionFailure<Entries>,
  CompositionOrder<Entries>
>

/** What `Game.Schedule.transitions(...)` accepts: transition schedules, or bundles of them (flattened in place). */
export type TransitionBundleInput<S extends Schema.Any = Schema.Any, Root = unknown> =
  | StateMachine.AnyTransitionSchedule<S, Root>
  | TransitionBundleDefinition<S, ReadonlyArray<StateMachine.AnyTransitionSchedule<S, Root>>, any, Root, any, any>

type FlattenTransitionEntry<Entry> =
  Entry extends TransitionBundleDefinition<any, infer InnerEntries, any, any, any, any>
    ? InnerEntries[number]
    : Extract<Entry, StateMachine.AnyTransitionSchedule<any, any>>

/** The transition schedules of `Entries` with nested bundles flattened, as one bundle carries them. */
export type FlattenTransitionEntries<
  Entries extends ReadonlyArray<TransitionBundleInput<any, any>>
> = ReadonlyArray<FlattenTransitionEntry<Entries[number]>>

/** The requirements of every transition schedule in a bundle; `applyStateTransitions(bundle)` carries them. */
export type TransitionBundleRequirements<
  Entries extends ReadonlyArray<StateMachine.AnyTransitionSchedule<any, any>>
> = Requirement.Of<Entries[number]>

/** The expected failures of every transition schedule in a bundle; `applyStateTransitions(bundle)` carries them. */
export type TransitionBundleFailure<
  Entries extends ReadonlyArray<StateMachine.AnyTransitionSchedule<any, any>>
> = CarriedFailure<Entries[number]>


/**
 * Applies every command queued so far, including commands queued by earlier
 * schedule runs.
 */
export const applyDeferred = (): ApplyDeferredStep => ({ kind: "applyDeferred" })

/**
 * Groups transition schedules into one bundle for
 * {@link applyStateTransitions}. Use `Game.Schedule.transitions(...)`,
 * which checks the entries against the bound game.
 */
export const transitions = <
  S extends Schema.Any,
  const Entries extends ReadonlyArray<TransitionBundleInput<S, any>>
>(...entries: Entries): TransitionBundleDefinition<
  S,
  FlattenTransitionEntries<Entries>,
  TransitionBundleRequirements<FlattenTransitionEntries<Entries>>,
  unknown,
  TransitionBundleRequirements<FlattenTransitionEntries<Entries>>,
  TransitionBundleFailure<FlattenTransitionEntries<Entries>>,
  CompositionOrder<Entries>
> => {
  const flattened = entries.flatMap((entry) =>
    "kind" in entry && entry.kind === "transitionBundle" ? [...entry.entries] : [entry]
  ) as unknown as FlattenTransitionEntries<Entries>

  return {
    kind: "transitionBundle",
    entries: flattened,
    requirements: Requirement.collect(flattened.flatMap((entry) => entry.requirements))
  } as TransitionBundleDefinition<
    S,
    FlattenTransitionEntries<Entries>,
    TransitionBundleRequirements<FlattenTransitionEntries<Entries>>,
    unknown,
    TransitionBundleRequirements<FlattenTransitionEntries<Entries>>,
    TransitionBundleFailure<FlattenTransitionEntries<Entries>>,
    CompositionOrder<Entries>
  >
}

/**
 * The marker that applies queued commands, then commits queued next states,
 * running the given bundle's transition schedules. Use
 * `Game.Schedule.applyStateTransitions(...)`, which checks the bundle
 * against the bound game.
 */
export const applyStateTransitions = <
  const Bundle extends TransitionBundleDefinition<any, any, any, any, any, any> | undefined = undefined
>(bundle?: Bundle): ApplyStateTransitionsStep<Bundle> => ({
  kind: "applyStateTransitions",
  bundle
}) as ApplyStateTransitionsStep<Bundle>

/**
 * Builds one schedule from systems, marker steps, and nested schedules.
 *
 * Nested schedules are flattened in place, so reusable pieces compose into
 * one ordered step list. The schema is inferred from the first system or
 * nested schedule; `Game.Schedule(...)` supplies it from the bound game
 * instead, so marker-only schedules are valid there.
 */
export function Schedule<const Entries extends ReadonlyArray<ScheduleEntry>>(
  ...entries: Entries & ValidateUniqueScheduleSystems<Entries>
): AnonymousScheduleBuildFor<EntrySchema<Entries[number]>, Entries> {
  validateEntries(entries)
  return buildSchedule(findPlanSchema(entries), entries)
}

const buildSchedule = <S extends Schema.Any, const Entries extends ReadonlyArray<ScheduleEntry>>(
  schema: S,
  entries: Entries
): AnonymousScheduleBuildFor<S, Entries> => {
  const steps = normalizeEntries(entries)
  validateUniqueSystemSteps(steps, "schedule")
  return {
    kind: "schedule",
    schema,
    steps,
    systems: collectUniqueSystems(steps),
    requirements: collectStepRequirements(steps)
  } as AnonymousScheduleBuildFor<S, Entries>
}

/**
 * Builds one schedule for a known schema.
 */
export const make = <S extends Schema.Any, const Entries extends ReadonlyArray<ScheduleEntry>>(
  schema: S,
  entries: Entries & ValidateUniqueScheduleSystems<Entries>
): AnonymousScheduleBuildFor<S, Entries> => buildSchedule(schema, entries)

/**
 * Builds one schedule whose systems run only while every condition passes,
 * in addition to their own `when` conditions: the group equivalent of a
 * system's `when`, for gating many systems on one mode (playing, paused,
 * a hit-stop) without repeating it on each.
 *
 * Use this when the gated systems should drop the events published while
 * they were gated (a mode change makes them stale). Use `pauseWhile` instead
 * when they must read that backlog on resume (hit-stop, pause menu); it takes
 * the conditions that pause, not the ones that run (`when([playing])`,
 * `pauseWhile([frozen])`). For one system, put the same conditions in its
 * spec's `when`.
 *
 * Conditions gate every system in `entries`, nested schedules included.
 * Marker steps (`applyDeferred`, `applyStateTransitions`) in the group still
 * run, and so do the transition schedules an `applyStateTransitions(bundle)`
 * in the group runs: gate those systems in their own specs. A gated system is the same system as far as the runtime is concerned:
 * it shares change detection and event cursors with the original and with
 * any other gated copy, so using one system in two groups of one schedule is
 * a duplicate like any other.
 */
export const when = <
  S extends Schema.Any,
  const Conditions extends ReadonlyArray<Condition>,
  const Entries extends ReadonlyArray<ScheduleEntry>
>(
  schema: S,
  conditions: Conditions,
  entries: Entries & ValidateUniqueScheduleSystems<Entries>
): ConditionalScheduleBuildFor<S, Conditions, Entries> => {
  const steps = normalizeEntries(entries).map((step) => isSystemStep(step) ? gate(step, conditions, []) : step)
  validateUniqueSystemSteps(steps, "schedule")
  return {
    kind: "schedule",
    schema,
    steps,
    systems: collectUniqueSystems(steps),
    requirements: collectStepRequirements(steps)
  } as unknown as ConditionalScheduleBuildFor<S, Conditions, Entries>
}

/**
 * A schedule whose systems are paused while any of `conditions` holds:
 * `pauseWhile([frozen, cutscene])` pauses during either. This is the opposite
 * polarity of `when`, which runs its systems while all of its conditions
 * hold, and a paused system keeps its place in the event streams it reads
 * (and in transition events and relation failures), so it sees everything
 * published during the pause once it runs again. `when` discards those
 * messages, which is right for a mode change (menu, game over) but loses the
 * last hit of a step that started a hit-stop, or the kill that fired a
 * passive. Use `pauseWhile` for a freeze whose events stay valid, and `when`
 * for a mode after which they are stale; nest them to combine both (runs when
 * playing, pauses while frozen). Marker steps in the group still run.
 *
 * A paused reader holds its stream entries, so a long pause can reach
 * `Runtime.streamCapacity`; past it the oldest are dropped and the reader
 * sees `lagged() === true` when it resumes.
 *
 * @example
 * ```ts
 * const HitStop = Game.StateMachine("Game/HitStop", { Running: {}, Frozen: {} })
 * const ApplyHits = Game.System("Game/ApplyHits", { events: { hits: Game.System.readEvent(Hit) } }, ({ events }) => {
 *   for (const hit of events.hits.all()) console.log(hit.amount)
 * })
 * // ---cut---
 * const frozen = Game.Condition.inState(HitStop, "Frozen")
 * const gameplay = Game.Schedule.when([Game.Condition.inState(GameFlow, "Playing")],
 *   Game.Schedule.pauseWhile([frozen], Move, ApplyHits)
 * )
 * ```
 */
export const pauseWhile = <
  S extends Schema.Any,
  const Conditions extends ReadonlyArray<Condition>,
  const Entries extends ReadonlyArray<ScheduleEntry>
>(
  schema: S,
  conditions: Conditions,
  entries: Entries & ValidateUniqueScheduleSystems<Entries>
): ConditionalScheduleBuildFor<S, Conditions, Entries> => {
  const steps = normalizeEntries(entries).map((step) => isSystemStep(step) ? gate(step, [], conditions) : step)
  validateUniqueSystemSteps(steps, "schedule")
  return {
    kind: "schedule",
    schema,
    steps,
    systems: collectUniqueSystems(steps),
    requirements: collectStepRequirements(steps)
  } as unknown as ConditionalScheduleBuildFor<S, Conditions, Entries>
}

/** A copy of `system` with extra `when` (skipping) and `pauseWhile` (pausing) conditions, sharing runtime state with the original. */
const gate = (system: AnySystem, when: ReadonlyArray<Condition>, pauseWhile: ReadonlyArray<Condition>): AnySystem => ({
  ...system,
  spec: { ...system.spec, when: [...when, ...system.spec.when], pauseWhile: [...pauseWhile, ...system.spec.pauseWhile] },
  requirements: Requirement.collect([...system.requirements, ...[...when, ...pauseWhile].flatMap((condition) => condition.requirements)]),
  base: system.base ?? system
})

/** Whether a schedule step or entry is a system (not a marker or a nested schedule). */
export const isSystemStep = (step: ScheduleStep | ScheduleEntry): step is AnySystem =>
  typeof step === "object" && step !== null && "spec" in step

const isScheduleEntry = (entry: ScheduleEntry): entry is ScheduleDefinition<any, any, any, any, any> =>
  typeof entry === "object" && entry !== null && "kind" in entry && entry.kind === "schedule"

const describeValue = (value: unknown): string =>
  value === null ? "null"
  : typeof value !== "object" ? `${typeof value} ${String(value)}`
  : `an object with keys ${Object.keys(value).join(", ") || "(none)"}`

/**
 * Rejects entries that are not systems, schedules, or marker steps, with a
 * message naming the entry. The types already prevent this; it catches
 * values that bypassed them (a stale import that is `undefined`, a
 * dynamically built list), which otherwise fail deep inside with an
 * unhelpful error.
 */
const validateEntries = (entries: ReadonlyArray<unknown>): void => {
  entries.forEach((entry, index) => {
    const valid = typeof entry === "object" && entry !== null && (
      "spec" in entry ||
      ("kind" in entry && (entry.kind === "schedule" || entry.kind === "applyDeferred" || entry.kind === "applyStateTransitions"))
    )
    if (!valid) {
      throw new Error(`Schedule entry ${index} is not a system, a schedule, or a marker step: got ${describeValue(entry)}. Is an import undefined?`)
    }
  })
}

const normalizeEntries = (entries: ReadonlyArray<ScheduleEntry>): ReadonlyArray<ScheduleStep> => {
  validateEntries(entries)
  return entries.flatMap((entry) =>
    isScheduleEntry(entry)
      ? [...entry.steps]
      : [entry]
  )
}

const findPlanSchema = <Entries extends ReadonlyArray<ScheduleEntry>>(
  entries: Entries
): EntrySchema<Entries[number]> => {
  const owner = entries.find((entry) => isSystemStep(entry) || "schema" in entry)
  if (!owner) {
    throw new Error("Schedule plan must include at least one system or schedule to infer its schema; use Game.Schedule(...) for marker-only schedules")
  }
  return (isSystemStep(owner) ? owner.spec.schema : owner.schema) as EntrySchema<Entries[number]>
}

const collectUniqueSystems = (steps: ReadonlyArray<ScheduleStep>): ReadonlyArray<AnySystem> => {
  const unique = new Map<symbol, AnySystem>()
  for (const step of steps) {
    if (isSystemStep(step) && !unique.has(step.ordering.key)) {
      unique.set(step.ordering.key, step)
    }
  }
  return [...unique.values()]
}

const collectStepRequirements = (
  steps: ReadonlyArray<ScheduleStep>
): ReadonlyArray<Requirement.Requirement> => Requirement.collect(steps.flatMap((step) => {
  if (isSystemStep(step)) return step.requirements
  if (step.kind === "applyStateTransitions") return step.bundle?.requirements ?? []
  return []
})) as ReadonlyArray<Requirement.Requirement>

const validateUniqueSystemSteps = (
  steps: ReadonlyArray<ScheduleStep>,
  context: string
): void => {
  const keys = new Set<symbol>()
  for (const step of steps) {
    if (!isSystemStep(step)) continue
    if (keys.has(step.ordering.key)) {
      throw new Error(`Duplicate system step in ${context}: ${step.ordering.name}`)
    }
    keys.add(step.ordering.key)
  }
}
