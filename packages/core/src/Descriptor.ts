/**
 * Nominal descriptor constructors for schema authoring.
 *
 * Descriptors are the stable typed identities behind every public ECS surface:
 * schema entries, query slots, system specs, runtime provisioning, long-lived
 * handle intents, and relationships.
 *
 * If `Schema` answers "what world can exist?", descriptors answer "what is
 * each named thing in that world?" They are the vocabulary the rest of the
 * ECS system reuses everywhere else.
 *
 * The normal authoring flow is:
 *
 * 1. declare descriptors with `Descriptor.*`
 * 2. register them in `Schema.fragment(...)`
 * 3. bind one `Game` with `Schema.bind(...)`
 *
 * Reach for this module first whenever you introduce a new component,
 * resource, event, or service to the game. A game-wide mode whose transitions
 * matter is a state machine (`Game.StateMachine(...)`); a state each entity
 * has on its own is a component (`Descriptor.EntityState(...)`).
 *
 * Identity is `(kind, name)`: names are unique per kind across everything
 * bound with `Schema.bind`, and a clash between fragments is rejected there.
 * Prefix every name with the game or package (`"Game/Position"`), as the
 * `ritmo/prefix-descriptor-and-system-names` lint rule requires.
 *
 * @module Descriptor
 * @docGroup core
 *
 * @groupDescription Namespaces
 * Grouped descriptor helper types for narrowing and reflecting descriptor metadata.
 *
 * @groupDescription Interfaces
 * Public descriptor contracts and constructor-aware descriptor variants.
 *
 * @groupDescription Type Aliases
 * Shared descriptor identities and helper types used throughout the ECS surface.
 *
 * @groupDescription Variables
 * Stable runtime markers used to brand descriptor kinds and constructor-aware variants.
 *
 * @groupDescription Functions
 * Authoring helpers for declaring components, resources, services, and events.
 *
 * @example
 * ```ts
 * // Components describe per-entity state that queries can match. Game state
 * // a save must keep is constructed from a schema the game brings (Zod here):
 * const Position = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Position")
 * // What is rebuilt each run or belongs to the host is transient: saves skip it.
 * const Sprite = Descriptor.TransientComponent<{ frame: number }>()("Game/Sprite")
 *
 * // Resources describe singleton world data shared across systems, saved or transient alike.
 * const Score = Descriptor.ConstructedResource(z.int().min(0))("Game/Score")
 * const DeltaTime = Descriptor.TransientResource<number>()("Game/DeltaTime")
 *
 * // Events describe messages between systems, read once per reader.
 * const DamageTaken = Descriptor.Event<{ amount: number }>()("Game/DamageTaken")
 *
 * // Services describe host capabilities that live outside ECS storage.
 * const Logger = Descriptor.Service<{ log: (message: string) => void }>()("Game/Logger")
 * ```
 */
export type DescriptorTypeId = "~ritmo/Descriptor"
/** The key under which a constructed descriptor carries its schema's raw and error types; never written by games. */
export type DescriptorConstructionTypeId = "~ritmo/DescriptorConstruction"

/**
 * Runtime value for the descriptor type id.
 */
const descriptorTypeId: DescriptorTypeId = "~ritmo/Descriptor"
const descriptorConstructionTypeId: DescriptorConstructionTypeId = "~ritmo/DescriptorConstruction"

/**
 * The public categories of nominal descriptors used by the engine.
 *
 * Descriptors are the strongly typed identities behind components, resources,
 * events, and dependency-injected services.
 */
export type DescriptorKind = "component" | "resource" | "event" | "service"

/**
 * A branded identity for a schema item.
 *
 * Use descriptors instead of strings anywhere data is registered or accessed.
 * They are the foundation for schema typing, query typing, and system specs.
 */
export interface Descriptor<
  out Kind extends DescriptorKind,
  out Name extends string,
  in out Value
> {
  readonly kind: Kind
  readonly name: Name
  readonly key: symbol
  readonly [descriptorTypeId]: {
    readonly _Value: (_: Value) => Value
  }
}

/**
 * The Standard Schema v1 interface (https://standardschema.dev), the one
 * schema contract Ritmo reads. Zod, Valibot, and ArkType schemas are
 * Standard Schemas as they are; an Effect schema goes through the `codec`
 * helper in the skill's `references/effect.md`, which also encodes. `Input` is the saved form a schema
 * decodes, `Output` the value it produces.
 *
 * Ritmo ships no schemas of its own: the game brings them.
 */
export interface StandardSchema<Input, Output> {
  readonly "~standard": {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) => StandardSchema.Result<Output> | Promise<StandardSchema.Result<Output>>
    readonly types?: { readonly input: Input; readonly output: Output } | undefined
  }
}

export namespace StandardSchema {
  /** What `validate` returns: the decoded `value`, or the `issues` that rejected the input. */
  export type Result<Output> =
    | { readonly value: Output; readonly issues?: undefined }
    | { readonly issues: ReadonlyArray<Issue> }
  /** One reason a schema rejected its input, with the `path` to the bad field when there is one. */
  export interface Issue {
    readonly message: string
    readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined
  }
}

/**
 * A codec: what a constructed component or resource, or a state with data,
 * is validated and saved with. It is a Standard Schema that decodes the
 * saved form (`Encoded`) into the value (`Type`), carrying under `"~encode"`
 * a Standard Schema back to the saved form when the two differ (an
 * `Option`, a `Map`, a `Date`, a class).
 *
 * A schema whose value is already its saved form (plain numbers, strings,
 * arrays, and objects) needs no `"~encode"`, so a Zod, Valibot, or ArkType
 * schema passes as it is. A schema that transforms its value does not
 * compile without one: build it with the skill's helper for Zod or Effect
 * (`references/zod.md`, `references/effect.md`), or write the reverse schema
 * with any library (`{ "~standard": decode["~standard"], "~encode": back }`).
 * The key starts with `~`, like
 * Standard Schema's own, so it never collides with a library's methods (Zod
 * schemas have an `encode()` method). `runtime.snapshot()` runs
 * `"~encode"`, and `runtime.restore(...)` and the raw APIs (`setRaw`,
 * `entryRaw`) run the schema.
 *
 * @example
 * ```ts
 * import { Schema } from "effect"
 *
 * // A plain value: the schema as it is (Zod here; Valibot and ArkType alike)
 * const Position = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Position")
 * // A value that transforms: the schema and its "~encode" (Effect, through the playbook's `codec`)
 * const Inventory = Descriptor.ConstructedComponent(codec(Schema.ReadonlyMap(Schema.String, Schema.Int)))("Game/Inventory")
 * // Any library: the reverse schema by hand (Valibot here)
 * const Born = Descriptor.ConstructedComponent({
 *   "~standard": v.pipe(v.string(), v.isoTimestamp(), v.transform((text) => new Date(text)))["~standard"],
 *   "~encode": v.pipe(v.date(), v.transform((date) => date.toISOString()))
 * })("Game/Born")
 * ```
 */
export type Codec<Type, Encoded = Type> = StandardSchema<Encoded, Type> & {
  readonly "~encode"?: StandardSchema<Type, Encoded> | undefined
}

/** Why a value did not validate: the schema library's own issues, each with its path. */
export interface SchemaIssues {
  readonly _tag: "SchemaIssues"
  readonly issues: ReadonlyArray<StandardSchema.Issue>
}

/** The value a codec decodes to. */
export type CodecType<S> = S extends StandardSchema<infer _Encoded, infer Type> ? Type : never

/** The saved form a codec decodes from (and its `"~encode"` returns). */
export type CodecEncoded<S> = S extends StandardSchema<infer Encoded, infer _Type> ? Encoded : never

// `true` when every value of `T` survives `JSON.stringify` unchanged:
// primitives, arrays, and objects of them. Symbol keys are phantom brands.
type PlainData<T, Depth extends ReadonlyArray<0> = []> = unknown extends T ? true
  : Depth["length"] extends 10 ? true
  : T extends string | number | boolean | null | undefined ? true
  : T extends (...args: ReadonlyArray<any>) => unknown ? false
  : T extends ReadonlyArray<infer Item> ? PlainData<Item, [...Depth, 0]>
  : T extends object ? { readonly [K in keyof T]-?: K extends symbol ? true : PlainData<T[K], [...Depth, 0]> }[keyof T] | true
  : false

type PlainEncoded<Encoded> = false extends PlainData<Encoded>
  ? "the saved form of this schema is not plain data: decode it from numbers, strings, booleans, null, arrays, and objects"
  : never

type HasUnknown<T, Depth extends ReadonlyArray<0> = []> =
  0 extends 1 & T ? false
  : [unknown] extends [T] ? true
  : Depth["length"] extends 6 ? false
  : T extends ReadonlyArray<infer Item> ? HasUnknown<Item, [...Depth, 0]>
  : T extends object ? { readonly [K in keyof T]: K extends symbol ? false : HasUnknown<T[K], [...Depth, 0]> }[keyof T]
  : false

type UnknownTypeRejection<Type> = true extends HasUnknown<Type>
  ? "this schema decodes to unknown (such as z.custom(guard), which types its output as unknown): give it a typed schema of the saved shape refined by the guard, such as z.int().min(0).refine(guard)"
  : never

/** The message naming what is wrong with schema `S`, or `never` when Ritmo can validate and save with it. */
export type CodecRejection<S> = S extends StandardSchema<infer Encoded, infer Type>
  ? [UnknownTypeRejection<Type>] extends [never]
    ? S extends { readonly "~encode": StandardSchema<infer EncodeInput, infer EncodeOutput> }
      ? [Type] extends [EncodeInput]
        ? [EncodeOutput] extends [Encoded] ? PlainEncoded<Encoded>
        : "its ~encode does not return the saved form the schema decodes: make ~encode the schema's inverse"
      : "its ~encode does not take the value the schema decodes: make ~encode the schema's inverse"
    : [Type] extends [Encoded] ? PlainEncoded<Encoded>
    : "this schema changes its value when it decodes (an Option, a Map, a Date, a class): give it a ~encode schema back to the saved form (the skill's codec helper for Zod or Effect, or the reverse schema by hand)"
    : UnknownTypeRejection<Type>
  : never

/** The schema argument of a constructed descriptor, or the message naming what is wrong with it. */
export type CheckedCodec<S> = [CodecRejection<S>] extends [never] ? unknown : { readonly __fixCodec__: CodecRejection<S> }

/**
 * Descriptor whose values are validated by a schema: raw input
 * (`setRaw`, `entryRaw`, raw values given to `Game.Runtime.make`) and saved
 * values are decoded by it, and `runtime.snapshot()` encodes with it. `Raw`
 * is the saved form.
 */
export interface ConstructedDescriptor<
  out Kind extends DescriptorKind,
  out Name extends string,
  in out Value,
  Raw,
  Error
> extends Descriptor<Kind, Name, Value> {
  readonly [constructionKey]: Construction
  readonly [descriptorConstructionTypeId]: {
    readonly _Raw: (_: never) => Raw
    readonly _Error: (_: never) => Error
  }
}

/**
 * Descriptor whose values are runtime-only: snapshots skip it.
 *
 * Use it for state that should not be saved or cannot be serialized, such as
 * per-frame input, caches, or references to host objects. On restore,
 * transient components are absent from restored entities and transient
 * resources take the value the runtime was made with.
 */
export interface TransientDescriptor<
  out Kind extends "component" | "resource",
  out Name extends string,
  in out Value
> extends Descriptor<Kind, Name, Value> {
  readonly transient: true
}

/**
 * Marks a component that is never edited in place: `Game.Query.write(...)`
 * rejects it, and the only way to change its value is to replace it with
 * `commands.insert(...)` (applied at `applyDeferred()`, seen by
 * `Query.changed(...)`).
 */
export interface Immutable {
  readonly immutable: true
}

/**
 * Options of the component descriptor constructors (`ConstructedComponent`,
 * `TransientComponent`).
 */
export interface ComponentOptions {
  /**
   * `true` for data that says what an entity is (a kind, a team, a tile) and
   * is replaced, never edited: queries can only read it, and
   * `commands.insert(...)` replaces it. Leave it out for state that systems
   * update every frame.
   */
  readonly immutable?: true
  /**
   * What each field of the value means: its unit, its expected range, and a
   * hint, keyed by the value's top-level fields (see {@link FieldMeta}).
   * Display and devtools only: the schema still decides what is valid.
   */
  readonly meta?: MetaInput
}

/**
 * Options of the resource descriptor constructors (`ConstructedResource`,
 * `TransientResource`).
 */
export interface ResourceOptions {
  /** What each field of the value means, as on a component (see {@link FieldMeta}). */
  readonly meta?: MetaInput
}

/**
 * What one field of a component or resource value means, declared in the
 * constructor's `meta` option next to the value's type or schema:
 *
 * - `unit`: what the number counts (`"points"`, `"px/s"`, `"steps"`).
 * - `range`: `[min, max]`, the values the field is expected to stay in;
 *   only on number fields.
 * - `hint`: one sentence on what the field is for, read by an agent.
 *
 * A literal that breaks these rules (an empty `unit`, a `range` with min
 * above max) does not compile. A computed value (`range: [-SPEED, SPEED]`,
 * a `unit` from a table) is accepted, and the constructor throws if it is
 * wrong when it runs.
 *
 * Metadata never replaces validation: the schema (or the value's type)
 * decides what is valid, and `range` is advisory. A devtools session reports
 * every write outside it as an `out-of-range` warning; production runtimes
 * never read it. `describe()` lists it, the monitor shows it next to values,
 * and snapshots do not save it.
 *
 * Keys are top-level fields only: a nested field (`stats.hp`) is described on
 * its parent field with `hint`, or moved into its own component.
 *
 * @example
 * ```ts
 * const Health = Descriptor.ConstructedComponent(z.object({ hp: z.number(), regen: z.number() }))("Game/Health", {
 *   meta: {
 *     hp: { unit: "points", range: [0, 100], hint: "Hit points left; 0 despawns the entity." },
 *     regen: { unit: "points/s", range: [0, 5] }
 *   }
 * })
 * ```
 */
export interface FieldMeta {
  readonly unit?: string
  readonly range?: readonly [min: number, max: number]
  readonly hint?: string
}

/** The loose shape of a `meta` option before {@link CheckedMeta} checks it against the value. */
export type MetaInput = { readonly [field: string]: object }

/** The fields of `Value` that `meta` can describe: its top-level string keys (none for a primitive or an array). */
export type MetaField<Value> = [Value] extends [ReadonlyArray<unknown>] ? never
  : [Value] extends [object] ? keyof Value & string
  : never

// Rejections are objects: a message string would intersect with the given literal to `never`.
// A literal that is wrong does not compile; a computed value (`number`,
// `string`) is checked when the constructor runs, which throws on a wrong one.
type CheckedRange<Given> =
  Given extends readonly [infer Min extends number, infer Max extends number]
    ? CompareNum<Min, Max> extends "1"
      ? { readonly __fixMeta__: "`range` must be [min, max] with min <= max" }
      : readonly [min: number, max: number]
    : { readonly __fixMeta__: "`range` must be a pair [min, max] of finite numbers with min <= max" }

type CheckedFieldMeta<Field, Given> = {
  readonly [Key in keyof Given]: Key extends "unit" | "hint"
    ? Given[Key] extends ""
      ? { readonly __fixMeta__: "`unit` and `hint` must be non-empty strings" }
      : Given[Key] extends string
        ? string
        : { readonly __fixMeta__: "`unit` and `hint` are strings" }
    : Key extends "range" ? [Exclude<Field, undefined>] extends [number] ? CheckedRange<Given[Key]>
      : { readonly __fixMeta__: "`range` is only for number fields: describe this field with `unit` or `hint`" }
    : { readonly __fixMeta__: "a field's meta has only `unit`, `range`, and `hint`" }
}

/**
 * The `meta` argument for a value of type `Value`: each key a field of
 * `Value` with its {@link FieldMeta}, or the message naming what is wrong
 * (with the value's fields under `fields`).
 */
export type CheckedMeta<Value, Meta> = {
  readonly [Field in keyof Meta]: Field extends MetaField<Value> & keyof Value ? CheckedFieldMeta<Value[Field], Meta[Field]>
    : [MetaField<Value>] extends [never] ? { readonly __fixMeta__: "this value has no fields: meta describes the top-level fields of an object value" }
    : { readonly __fixMeta__: "not a field of this value: meta keys are the value's top-level fields"; readonly fields: MetaField<Value> }
}

/** The options argument of a component or resource constructor for `Value`: `Options`, with its `meta` checked by {@link CheckedMeta}. */
export type CheckedOptions<Value, Options> = Options extends { readonly meta: infer Meta } ? { readonly meta: CheckedMeta<Value, Meta> } : unknown

/** The descriptor a component constructor returns for `Options`: `D`, plus `Immutable` when `immutable: true`. */
export type WithComponentOptions<D, Options extends ComponentOptions> =
  Options extends { readonly immutable: true } ? D & Immutable : D

const applyComponentOptions = <D extends { readonly name: string }>(descriptor: D, options: ComponentOptions | undefined): D =>
  withMeta(options?.immutable === true ? { ...descriptor, immutable: true } : descriptor, options?.meta)

/**
 * Whether a component descriptor was declared `immutable: true` (readable by
 * queries, replaced only with `commands.insert(...)`).
 */
export const isImmutable = (descriptor: Descriptor.Any): descriptor is Descriptor.Any & Immutable =>
  "immutable" in descriptor && descriptor.immutable === true

/**
 * Type-level helpers for working with descriptors.
 */
export namespace Descriptor {
  /**
   * Any supported descriptor.
   */
  export type Any = Descriptor<DescriptorKind, string, any>
  /**
   * Any descriptor made from a schema (`ConstructedComponent`,
   * `ConstructedResource`): its values are validated and saved.
   */
  export type AnyConstructed = ConstructedDescriptor<DescriptorKind, string, any, any, any>
  /**
   * Any transient descriptor (`TransientComponent`, `TransientResource`):
   * kept out of snapshots (a rewind still puts its values back).
   */
  export type AnyTransient = TransientDescriptor<"component" | "resource", string, any>
  /**
   * Extracts the runtime value associated with a descriptor.
   */
  export type Value<T extends Any> = T extends Descriptor<infer _Kind, infer _Name, infer Value> ? Value : never
  /**
   * Extracts the descriptor name.
   */
  export type Name<T extends Any> = T extends Descriptor<infer _Kind, infer Name, infer _Value> ? Name : never
  /**
   * The raw input a constructed descriptor's schema decodes (what
   * `Game.Command.entryRaw` and `setRaw` accept); `never` for a transient
   * descriptor.
   */
  export type Raw<T extends Any> = T extends ConstructedDescriptor<infer _Kind, infer _Name, infer _Value, infer Raw, infer _Error>
    ? Raw
    : never
  /**
   * The error a constructed descriptor's schema reports when raw input does
   * not decode; `never` for a transient descriptor.
   */
  export type ConstructionError<T extends Any> =
    T extends ConstructedDescriptor<infer _Kind, infer _Name, infer _Value, infer _Raw, infer Error>
      ? Error
      : never
}

/**
 * Internal descriptor constructor shared by all descriptor helpers.
 *
 * The runtime value is intentionally tiny: only category, name, and a stable
 * symbol key are needed.
 */
const makeDescriptor = <Kind extends DescriptorKind, Name extends string, Value>(
  kind: Kind,
  name: Name
): Descriptor<Kind, Name, Value> =>
  ({
    kind,
    name,
    key: Symbol.for(`ritmo/${kind}/${name}`)
  }) as Descriptor<Kind, Name, Value>

const makeTransientDescriptor = <Kind extends "component" | "resource", Name extends string, Value>(
  kind: Kind,
  name: Name
): TransientDescriptor<Kind, Name, Value> =>
  ({
    kind,
    name,
    key: Symbol.for(`ritmo/${kind}/${name}`),
    transient: true
  }) as TransientDescriptor<Kind, Name, Value>

const makeConstructedDescriptor = <
  Kind extends DescriptorKind,
  Name extends string,
  Value,
  Raw,
  Error
>(
  kind: Kind,
  name: Name,
  schema: Codec<unknown, unknown>
): ConstructedDescriptor<Kind, Name, Value, Raw, Error> =>
  ({
    kind,
    name,
    key: Symbol.for(`ritmo/${kind}/${name}`),
    [constructionKey]: construction(schema)
  }) as unknown as ConstructedDescriptor<Kind, Name, Value, Raw, Error>

/**
 * The message naming why `Value` cannot be the value of a descriptor of
 * `Kind`, or `never` when it can. `any` turns off every check on the
 * descriptor's reads and writes, and `never` erases the fragment it is listed in.
 */
type Article<Kind extends string> = Kind extends "event" ? "an" : "a"

type ValueRejection<Kind extends string, Value> = 0 extends 1 & Value
  ? `${Article<Kind>} ${Kind} value cannot be \`any\`: give it a type (use \`unknown\` for a value you never read)`
  : [Value] extends [never] ? `${Article<Kind>} ${Kind} value cannot be \`never\`: give it a type (use \`{}\` for a marker)`
  : never

/** `Make`, or, when `Value` is rejected, a function whose only parameter is the message. */
type CheckedValue<Kind extends string, Value, Make> = [ValueRejection<Kind, Value>] extends [never] ? Make
  : (name: ValueRejection<Kind, Value>) => never

/**
 * The fix a descriptor names when its name is typed `string` rather than a
 * literal (see {@link Named}).
 */
export type NameFix = "a descriptor's name is a literal type: pass the name as a literal or `as const`, or make the helper generic over it, <const Name extends string>(name: Name)"

/**
 * `D`, or, when `Name` is `string` (a helper typed `(name: string) => ...`),
 * a value no API takes, whose only field names the fix. Two descriptors with
 * a `string` name would have one type, so the compiler could not tell them
 * apart: every descriptor constructor that takes a name returns this, and
 * the first place the value is used fails with the message.
 */
export type Named<Name extends string, D> = string extends Name ? { readonly __fixName__: NameFix } : D

/**
 * The first call of `Descriptor.TransientComponent<Value>()` and its siblings takes no
 * argument: the name goes in the second call. No value has this type; it
 * names the fix when the name is passed to the first call.
 */
type NameInSecondCall<Constructor extends string> =
  `the name goes in the second call: Descriptor.${Constructor}<Value>()(name)` & { readonly __never__: never }

/**
 * Marks a component descriptor whose fields are stored as Structure-of-Arrays
 * columns (`{ x: z.number(), y: z.number() }` or `{ x: 0, y: 0 }`).
 * Query batches expose each field directly as its own contiguous column.
 */
export interface StructDescriptor {
  readonly [structFieldsKey]: ReadonlyArray<string>
}

/** A record of field codecs accepted by {@link ConstructedComponent} for Structure-of-Arrays storage. */
export type FieldCodecs = Readonly<Record<string, Codec<any, any>>>

/**
 * Why a schema that decodes `Value` cannot give a {@link ConstructedComponent}
 * its column: `"mixed"`, `"any"`, or `never` when it can.
 *
 * Ritmo stores a schema of numbers in a `Float64Array` column, which holds
 * only numbers, and picks the column by asking the schema at runtime
 * (`isProvenNumericCodec`). It tries `null`, `undefined`, `true`, and `false`,
 * which are all the values of their types, so a number beside any of those is
 * decided there. It cannot find the string, the object, or the array a refined
 * schema takes (`number | string` with a minimum length refuses every
 * sample), so the type is the check for those: a value with a number part and
 * a part of any other kind is `"mixed"` (`number | string`, `1 | 2 | "none"`,
 * `number | bigint`, `number | { hp: number }`, `number | {}`), and `any` may
 * be one.
 *
 * It asks which members of the union are numbers, so one type that a number
 * fits without being named stays: `{}`. Valibot and Effect type an empty
 * object as `{}`, and games declare components with one. A schema typed `{}`
 * that takes numbers and names is stored like the `number | string` it is.
 */
type ColumnFault<Value> =
  0 extends 1 & Value ? "any"
  : [Value] extends [number | boolean | null | undefined] ? never
  : [Extract<Value, number>] extends [never] ? never
  : "mixed"

/**
 * The message for a {@link ColumnFault} of `Schema`, or `never` for a schema
 * typed `Codec<any, any>` itself. `Subject` starts the message (`this schema`,
 * or a field's name) and `Whole` names the object schema to move the value into.
 *
 * `Codec<any, any>` is the type the compiler puts in place of an argument no
 * overload takes, and it prints the overload with it: a message here would be
 * about a schema nobody passed. `Codec` alone has an optional `"~encode"`,
 * which is how it is told from `z.any()` and from `StandardSchema<any, any>`.
 * So a schema a game annotates `Codec<any, any>` compiles, like a cast.
 */
type ColumnRejection<Schema, Fault, Subject extends string, Whole extends string> =
  Fault extends "mixed"
    ? `${Subject} takes a number and a string, object, or array, and it may get a Float64Array column, which holds only numbers: give it numbers alone (z.number().nullable() if it can be absent), or ${Whole}: Descriptor.ConstructedComponent(objectSchema)(name)`
  : Schema extends { readonly "~encode": unknown } ? AnyColumnRejection<Subject>
  : "~encode" extends keyof Schema ? never
  : AnyColumnRejection<Subject>

type AnyColumnRejection<Subject extends string> =
  `${Subject} decodes to any (z.any()), which may be a number or a string, and it may get a Float64Array column, which holds only numbers: give it a typed schema of the saved shape refined by its check, such as z.int().min(0).refine(check)`

/**
 * What is wrong with schema `S` as the schema of a column: `"codec"` when
 * Ritmo cannot validate and save with it ({@link CodecRejection}), a
 * {@link ColumnFault}, or `never`. It has no field name in it, so the
 * compiler answers once for each schema type in a program.
 */
type ColumnSchemaFault<S> = [CodecRejection<S>] extends [never] ? ColumnFault<CodecType<S>> : "codec"

/**
 * For each field of {@link ConstructedComponent} field schemas, the message
 * of its {@link ColumnFault}, which starts with the field's name, or `never`.
 * A field its own schema check rejects is left to that message. Read it as
 * `FieldColumnRejections<F>[keyof F]`: the compiler then prints the messages,
 * and not this type's name.
 */
type FieldColumnRejections<F extends FieldCodecs> = {
  readonly [K in keyof F]: [CodecRejection<F[K]>] extends [never]
    ? [ColumnFault<CodecType<F[K]>>] extends [never] ? never
      : ColumnRejection<F[K], ColumnFault<CodecType<F[K]>>, K & string, "give the component one schema of the whole object">
    : never
}

/**
 * Rejects an empty record of field schemas, a field schema Ritmo cannot
 * validate and save with ({@link CheckedCodec}), and a field schema that
 * cannot give the field its column ({@link ColumnFault}). Each such field
 * gets its own message.
 *
 * The messages of the column check are one property of the whole argument,
 * and not one per field: TypeScript 5.9 and 6.0 print the overload with the
 * fewest errors, so two fields with an error each would print the error of
 * the single-schema overload, which names no fix.
 */
type CheckedFieldCodecs<F extends FieldCodecs> = [keyof F] extends [never]
  ? { readonly __fixFields__: "a struct component needs at least one field" }
  : [{ readonly [K in keyof F]: ColumnSchemaFault<F[K]> }[keyof F]] extends [never] ? unknown
  : [FieldColumnRejections<F>[keyof F]] extends [never] ? { readonly [K in keyof F]: CheckedCodec<F[K]> }
  : { readonly __fixField__: FieldColumnRejections<F>[keyof F] }

/**
 * Rejects the single schema of a {@link ConstructedComponent} that Ritmo
 * cannot validate and save with ({@link CheckedCodec}), or that cannot give
 * the component its column ({@link ColumnFault}).
 */
type CheckedColumnSchema<S> = [CodecRejection<S>] extends [never]
  ? [ColumnFault<CodecType<S>>] extends [never] ? unknown
    : [ColumnRejection<S, ColumnFault<CodecType<S>>, "this schema", "make it a field of one object schema">] extends [never] ? unknown
    : { readonly __fixCodec__: ColumnRejection<S, ColumnFault<CodecType<S>>, "this schema", "make it a field of one object schema"> }
  : { readonly __fixCodec__: CodecRejection<S> }

/**
 * The message naming the fix for an argument no overload of
 * {@link ConstructedComponent} takes: a name, a schema
 * {@link CheckedColumnSchema} rejects, field schemas
 * {@link CheckedFieldCodecs} rejects, or anything else. It is the parameter of
 * the last overload, because that is the one whose error the compiler prints.
 */
type ConstructedArgumentFix<Argument> =
  [Argument] extends [string]
    ? { readonly __fixName__: "the name goes in the second call: Descriptor.ConstructedComponent(schema)(name), or Descriptor.ConstructedComponent({ x: schema, y: schema })(name)" }
  : [Argument] extends [Codec<any, any>]
    ? unknown extends CheckedColumnSchema<Argument> ? never : CheckedColumnSchema<Argument>
  : [Argument] extends [FieldCodecs]
    ? [keyof Argument] extends [never] ? CheckedFieldCodecs<Argument>
    : [FieldColumnRejections<Argument>[keyof Argument]] extends [never]
      ? [{ readonly [K in keyof Argument]: CodecRejection<Argument[K]> }[keyof Argument]] extends [never] ? never : CheckedFieldCodecs<Argument>
    : CheckedFieldCodecs<Argument>
  : { readonly __fixArgument__: "pass one schema for a single value, or an object of field schemas for a struct: Descriptor.ConstructedComponent(schema)(name), or Descriptor.ConstructedComponent({ x: schema, y: schema })(name)" }

type StructCodecValue<F extends FieldCodecs> = { readonly [K in keyof F]: CodecType<F[K]> }
type StructCodecRaw<F extends FieldCodecs> = { readonly [K in keyof F]: CodecEncoded<F[K]> }

/** Widens literal primitive defaults (`0`, `""`, `false`) to their base primitive types (`number`, `string`, `boolean`). */
type WidenFieldDefault<T> =
  T extends number ? number
  : T extends string ? string
  : T extends boolean ? boolean
  : T

type StructDefaultsValue<F extends Readonly<Record<string, unknown>>> = {
  readonly [K in keyof F]: WidenFieldDefault<F[K]>
}

/**
 * The fields of {@link TransientComponent} defaults whose type takes a number
 * and something else: `number | undefined`, `number | null`,
 * `number | string`, `1 | 2 | undefined`, `unknown`.
 */
type MixedNumberField<F extends Readonly<Record<string, unknown>>> = {
  readonly [K in keyof F]:
    [F[K]] extends [number] ? never
    : [number] extends [F[K]] ? K
    : [Extract<F[K], number>] extends [never] ? never
    : K
}[keyof F]

/**
 * Rejects an empty record of field defaults, and a field whose type takes a
 * number and something else. A field whose default is a number is stored in
 * a `Float64Array` column, which holds only numbers: `undefined` written to
 * it reads back `NaN`, and `null` reads back `0`. The type cannot tell which
 * of a mixed field's values is the default, so it rejects the field. Each
 * such field gets its own message.
 */
type CheckedFieldDefaults<F extends Readonly<Record<string, unknown>>> = [keyof F] extends [never]
  ? { readonly __fixFields__: "a struct component needs at least one field" }
  : [MixedNumberField<F>] extends [never] ? unknown
  : { readonly __fixField__: `${MixedNumberField<F> & string} takes a number and something else, but a number field is stored in a Float64Array column, which holds only numbers: type it number, with a number that means absent (such as -1), or declare the component with Descriptor.TransientComponent<Value>()(name)` }

/**
 * Defines a saved component: per-entity data validated by a schema the game
 * brings (any Standard Schema, see {@link Codec}). Raw input (`setRaw`,
 * `Game.Command.entryRaw`) and saved values are decoded by it, and snapshots
 * save its values through its `"~encode"`.
 *
 * Pass a record of field schemas (`{ x: z.number(), y: z.number() }`) for
 * multi-field components: Ritmo stores each field in its own Structure-of-Arrays
 * column so query loops read and write fields directly with zero per-entity
 * object allocations, while snapshots still save `{ x, y }` plain objects.
 * Pass a single schema (`z.number()`, `z.enum(...)`, a branded schema, or a
 * custom codec) for single values, unions, arrays, or branded objects.
 *
 * A schema that takes a number may also take `null`, `undefined`, or a
 * boolean (`z.number().nullable()`), and nothing else, as the single schema
 * and as a field. Ritmo stores a schema of numbers alone in a `Float64Array`
 * column, which holds only numbers, and asks the schema which it is: it can
 * try `null`, `undefined`, `true`, and `false`, and cannot find the string
 * or the object a refined schema takes. So `z.union([z.int(), z.string()])`,
 * `z.json()`, and `z.any()` do not compile there. For a number or something
 * else, pass one object schema
 * (`z.object({ owner: z.union([z.int(), z.string()]) })`): its column holds
 * the objects.
 *
 * One limit: a schema whose type names `null`, `undefined`, or a boolean that
 * the schema itself refuses (`z.number().nullable().refine((value) => Number.isFinite(value))`)
 * gets the `Float64Array` column, where a write of that value is stored as a
 * number (`null` as `0`, `undefined` as `NaN`), so type the schema as what it
 * takes.
 *
 * Every component is either this or {@link TransientComponent}. Use this for
 * the game state a save must keep (positions, health, a unit's kind), and for
 * values that should never exist in the world in an unvalidated shape
 * (vectors, sizes, ids). Use `TransientComponent` for what is rebuilt after a
 * load or belongs to the host, and {@link Tag} for a marker with no data.
 *
 * @example
 * ```ts
 * // Multi-field component: Structure-of-Arrays columns (zero object allocations in loops)
 * const Position = Descriptor.ConstructedComponent({ x: z.number(), y: z.number() })("Game/Position")
 * // Single-value component:
 * const EnemyKind = Descriptor.ConstructedComponent(z.enum(["grunt", "boss"]))("Game/EnemyKind", { immutable: true })
 * // A branded value: only the schema's decode makes one, never a cast.
 * const Velocity = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }).brand<"Velocity">())("Game/Velocity")
 * // A number or something else: one object schema.
 * const Owner = Descriptor.ConstructedComponent(z.object({ owner: z.union([z.int(), z.string()]) }))("Game/Owner")
 * ```
 */
export function ConstructedComponent<const S extends Codec<any, any>>(
  schema: S & CheckedColumnSchema<S>
): <const Name extends string, const Options extends ComponentOptions = {}>(
  name: Name,
  options?: Options & CheckedOptions<CodecType<S>, Options>
) => Named<Name, WithComponentOptions<ConstructedDescriptor<"component", Name, CodecType<S>, CodecEncoded<S>, SchemaIssues>, Options>>
export function ConstructedComponent<const F extends FieldCodecs>(
  fields: F & CheckedFieldCodecs<F>
): <const Name extends string, const Options extends ComponentOptions = {}>(
  name: Name,
  options?: Options & CheckedOptions<StructCodecValue<F>, Options>
) => Named<Name, WithComponentOptions<StructDescriptor & ConstructedDescriptor<"component", Name, StructCodecValue<F>, StructCodecRaw<F>, SchemaIssues>, Options>>
/** Never the signature to call: it only carries the compiler's message for an argument the two signatures above reject, so pass one schema, or an object of field schemas. */
export function ConstructedComponent<const Argument, _NoTypeArgument extends never>(
  argument: Argument & ConstructedArgumentFix<Argument>
): never
export function ConstructedComponent(schemaOrFields: Codec<any, any> | FieldCodecs) {
  if (isStandardSchema(schemaOrFields)) {
    const numeric = isProvenNumericCodec(schemaOrFields)
    return (name: string, options?: ComponentOptions) => {
      const descriptor = makeConstructedDescriptor("component", name, schemaOrFields)
      if (numeric) (descriptor as unknown as Record<symbol, unknown>)[provenNumericKey] = true
      return applyComponentOptions(descriptor, options) as never
    }
  }
  const fields = Object.keys(schemaOrFields)
  const fieldNumeric = fields.map((key) => isProvenNumericCodec(schemaOrFields[key]!))
  const codec = structCodec(schemaOrFields)
  return (name: string, options?: ComponentOptions) => {
    const descriptor = makeConstructedDescriptor("component", name, codec)
    ;(descriptor as unknown as Record<symbol, unknown>)[structFieldsKey] = fields
    ;(descriptor as unknown as Record<symbol, unknown>)[structFieldNumericKey] = fieldNumeric
    return applyComponentOptions(descriptor, options) as never
  }
}

/**
 * The message naming the fix for an argument no overload of
 * {@link TransientComponent} takes: a name, field defaults
 * {@link CheckedFieldDefaults} rejects, or anything else. It is the parameter
 * of the last overload, because that is the one whose error the compiler
 * prints.
 */
type TransientArgumentFix<Argument> =
  [Argument] extends [string]
    ? { readonly __fixName__: "the name goes in the second call: Descriptor.TransientComponent(0)(name), Descriptor.TransientComponent({ x: 0, y: 0 })(name), or Descriptor.TransientComponent<Value>()(name)" }
  : [Argument] extends [Readonly<Record<string, unknown>>]
    ? unknown extends CheckedFieldDefaults<Argument> ? never : CheckedFieldDefaults<Argument>
  : { readonly __fixArgument__: "pass 0 for a numeric column, an object of field defaults for a struct, or a type argument and no value: Descriptor.TransientComponent<Value>()(name)" }

type TransientValueRejection<Value> = [ValueRejection<"component", Value>] extends [never]
  ? [Value] extends [number]
    ? [number] extends [Value]
      ? "pass 0 for a numeric transient component so Ritmo stores it in a typed Float64Array column: Descriptor.TransientComponent(0)(name)"
      : never
    : never
  : ValueRejection<"component", Value>

type CheckedTransientValue<Value, Make> = [TransientValueRejection<Value>] extends [never]
  ? Make
  : (name: TransientValueRejection<Value>) => never

/**
 * Defines a transient component: per-entity data that snapshots skip, with
 * no schema. A rewind (`runtime.checkpoint`) still puts it back.
 *
 * - Pass `0` (`TransientComponent(0)("Game/Speed")`) for a numeric column
 *   stored in contiguous `Float64Array` memory.
 * - Pass a plain object of field defaults (`TransientComponent({ x: 0, y: 0 })("Game/Velocity")`)
 *   for a multi-field Structure-of-Arrays component (zero per-entity object
 *   allocations in query loops; every numeric field gets a `Float64Array` column).
 *   A numeric field is typed `number` alone, because that column holds only
 *   numbers: for a number that can be absent, use a number that means absent
 *   (such as `-1`), or declare the whole component with a type argument.
 * - Call with a type argument and no runtime argument
 *   (`TransientComponent<SpriteRef>()("Game/Sprite")`) for objects, unions, or
 *   host references.
 *
 * @example
 * ```ts
 * // Multi-field component: Structure-of-Arrays columns
 * const Velocity = Descriptor.TransientComponent({ x: 0, y: 0 })("Game/Velocity")
 * // Numeric component: contiguous Float64Array column
 * const Speed = Descriptor.TransientComponent(0)("Game/Speed")
 * // Host / union / object component:
 * const Label = Descriptor.TransientComponent<string>()("Game/Label")
 * ```
 */
export function TransientComponent(
  sample: number
): <const Name extends string, const Options extends ComponentOptions = {}>(
  name: Name,
  options?: Options & CheckedOptions<number, Options>
) => Named<Name, WithComponentOptions<TransientDescriptor<"component", Name, number>, Options>>
export function TransientComponent<const F extends Readonly<Record<string, unknown>>>(
  fields: F & CheckedFieldDefaults<F>
): <const Name extends string, const Options extends ComponentOptions = {}>(
  name: Name,
  options?: Options & CheckedOptions<StructDefaultsValue<F>, Options>
) => Named<Name, WithComponentOptions<StructDescriptor & TransientDescriptor<"component", Name, StructDefaultsValue<F>>, Options>>
export function TransientComponent<Value>(
  _name?: NameInSecondCall<"TransientComponent">
): CheckedTransientValue<Value, <const Name extends string, const Options extends ComponentOptions = {}>(
  name: Name,
  options?: Options & CheckedOptions<Value, Options>
) => Named<Name, WithComponentOptions<TransientDescriptor<"component", Name, Value>, Options>>>
/**
 * Takes no argument a game passes: it names the fix for one the overloads
 * above reject (see `TransientArgumentFix`).
 */
export function TransientComponent<const Argument, _NoTypeArgument extends never>(
  argument: Argument & TransientArgumentFix<Argument>
): never
export function TransientComponent(sampleOrFields?: unknown) {
  if (typeof sampleOrFields === "number") {
    return (name: string, options?: ComponentOptions) => {
      const descriptor = makeTransientDescriptor("component", name)
      ;(descriptor as unknown as Record<symbol, unknown>)[provenNumericKey] = true
      return applyComponentOptions(descriptor, options) as never
    }
  }
  if (sampleOrFields !== undefined && typeof sampleOrFields === "object" && sampleOrFields !== null && !Array.isArray(sampleOrFields)) {
    const record = sampleOrFields as Record<string, unknown>
    const keys = Object.keys(record)
    const fieldNumeric = keys.map((key) => typeof record[key] === "number")
    return (name: string, options?: ComponentOptions) => {
      const descriptor = makeTransientDescriptor("component", name)
      ;(descriptor as unknown as Record<symbol, unknown>)[structFieldsKey] = keys
      ;(descriptor as unknown as Record<symbol, unknown>)[structFieldNumericKey] = fieldNumeric
      return applyComponentOptions(descriptor, options) as never
    }
  }
  return (name: string, options?: ComponentOptions) =>
    applyComponentOptions(makeTransientDescriptor("component", name), options) as never
}

/**
 * Defines a marker component: no data, only presence (`[Player, {}]`).
 *
 * A tag is saved: snapshots keep it and validate it on load like any
 * constructed component.
 *
 * @example
 * ```ts
 * const Player = Descriptor.Tag("Game/Player")
 * const Enemy = Descriptor.Tag("Game/Enemy")
 * ```
 */
export const Tag = <const Name extends string>(
  name: Name
): Named<Name, ConstructedDescriptor<"component", Name, {}, {}, SchemaIssues>> =>
  makeConstructedDescriptor("component", name, tagSchema) as never


/**
 * One state of an {@link EntityState} component or a `Game.StateMachine(...)`:
 * `{}` for a state without data, or the {@link Codec} of the state's data
 * (an object of fields, without `_tag`, which holds the state's name).
 */
export type StateDefinition = Readonly<Record<string, never>> | Codec<object, unknown>

/**
 * Every state of an entity state or a state machine, by state name: each a
 * {@link StateDefinition} (`CheckedStates` names what is wrong with one that
 * is not).
 */
export type StateDefinitions = Readonly<Record<string, object>>

/** The name of a state in `States`. */
export type StateName<States extends StateDefinitions> = keyof States & string

/** The data of one state: its schema's value, or nothing for `{}`. */
type StateData<Definition> = Definition extends StandardSchema<infer _Encoded, infer Data> ? Data : {}

/**
 * The value of state `State` (of every state, for a union): its name in
 * `_tag`, and its data. Use {@link EntityStateOf} or `Machine.StateOf` in
 * game code.
 */
export type StateValueOf<States extends StateDefinitions, State extends StateName<States>> = State extends unknown
  ? { readonly _tag: State } & StateData<States[State]> extends infer Value
    ? { readonly [Key in keyof Value]: Value[Key] }
    : never
  : never

/** The saved form of every state's value: its name in `_tag`, next to its data's saved form. */
export type StateEncodedOf<States extends StateDefinitions> = {
  readonly [State in StateName<States>]: { readonly _tag: State } & (States[State] extends StandardSchema<infer Encoded, infer _Data> ? Encoded : {}) extends infer Value
    ? { readonly [Key in keyof Value]: Value[Key] }
    : never
}[StateName<States>]

/**
 * The allowed moves of an {@link EntityState} component or a
 * `Game.StateMachine(...)`: for every state, the states it may move to (`[]`
 * for a state with no way out). Given as their `transitions` option.
 */
export type StateTransitions<States extends StateDefinitions> = {
  readonly [From in keyof States & string]: ReadonlyArray<keyof States & string>
}

/**
 * The `transitions` argument of an entity state or a state machine, with each
 * key that is not one of `States` rejected by a message naming the fix.
 */
export type CheckedTransitions<States extends StateDefinitions, Transitions> = Transitions & {
  readonly [Key in Exclude<keyof Transitions, keyof States>]: { readonly __fixTransitions__: "this key is not a state: `transitions` lists the moves of the declared states only" }
}

/**
 * A component whose value is one of a closed set of states, each with its own
 * data, and an optional graph of allowed moves. Built with {@link EntityState}.
 */
export interface EntityStateDescriptor<
  out Name extends string,
  in out States extends StateDefinitions,
  in out Transitions extends StateTransitions<States> | undefined
> extends ConstructedDescriptor<
  "component",
  Name,
  StateValueOf<States, StateName<States>>,
  StateEncodedOf<States>,
  SchemaIssues
> {
  readonly states: States
  readonly transitions: Transitions
}

/**
 * The value of an entity state component, or of one of its states: what
 * game functions that work on the state take and return.
 *
 * @example
 * ```ts
 * const fall = (air: Descriptor.EntityStateOf<typeof Contact, "air">, gravity: number) => air.vy - gravity
 * const describe = (contact: Descriptor.EntityStateOf<typeof Contact>) => contact._tag
 * ```
 */
export type EntityStateOf<
  D extends EntityStateDescriptor<string, any, any>,
  State extends keyof D["states"] & string = keyof D["states"] & string
> = StateValueOf<D["states"], State>

/**
 * The `states` argument of an entity state or a state machine, or the message
 * naming what is wrong with it: `Empty` is the message for a record without
 * states.
 */
export type CheckedStates<States extends StateDefinitions, Empty extends string> = [StateName<States>] extends [never]
  ? { readonly [Message in Empty]: StateDefinition }
  : { readonly [State in keyof States]: StateRejection<States[State]> }

type StateRejection<Definition> = Definition extends StandardSchema<infer _Encoded, infer Data>
  ? [CodecRejection<Definition>] extends [never]
    ? Data extends ReadonlyArray<unknown> ? { readonly __fixState__: "a state's data is an object of fields: decode it with an object schema" }
    : "_tag" extends keyof Data ? { readonly __fixState__: "`_tag` holds the state's name: give this field another name" }
    : unknown
  : CheckedCodec<Definition>
  : keyof Definition extends never ? unknown
  : { readonly __fixState__: "a state is `{}` or one schema for all of its data: wrap the fields in your library's object schema" }

/**
 * Defines a per-entity state: a component whose value is one of `states`,
 * each with its own fields, validated (so snapshots reject unknown states and
 * wrong fields), that behaves like any other component (storage, change
 * detection, rollback, traces).
 *
 * Use this when each entity has its own state: an enemy's attack windup, a
 * fighter on the ground or in the air, a unit's AI mode. Give each state the
 * data only it has (an airborne speed, a hitstun length), so a value can
 * never pair a state with data that does not belong to it. Data every state
 * shares stays in another component. Use `Game.StateMachine(...)` instead for
 * one game-wide mode (menu, playing, paused, game over): machines change only
 * at `applyStateTransitions(...)`, run `onEnter`/`onExit` schedules, and gate
 * systems with `Game.Condition.inState(...)`. An entity state does none of
 * that; it is data on an entity. A closed set of values with no moves (a
 * team, a direction) is a `Descriptor.ConstructedComponent(...)` with your
 * library's literal schema.
 *
 * The value is a tagged union: `_tag` is the state's name, next to that
 * state's fields. Its write slot moves with `transition(entity, { from, to, data })`,
 * which takes all of `to`'s fields so nothing carries over from `from`, and
 * changes the current state's fields with `update(entity, { state, data })`. Both are
 * a compare-and-set: they write only while the entity is still in `from` (or
 * `state`), and otherwise return an `EntityStateMismatch` failure. With
 * `transitions`, `to` is checked against the graph at compile time; the graph
 * lists every state (`[]` for one with no way out), and the slot's unchecked
 * `set` does not compile, so a system's moves are ones the graph lists. Writes are ordinary
 * component writes: immediate, visible to later systems, rolled back with a
 * failed system. There are no per-state schedules: branch on `get()._tag` in
 * the system that owns the component, and emit an event on a transition
 * other systems must react to.
 *
 * @example
 * ```ts
 * const Contact = Descriptor.EntityState("Game/Contact", {
 *   ground: z.object({ platform: z.int().nullable() }),
 *   air: z.object({ vy: z.number(), coyote: z.int() })
 * }, { transitions: { ground: ["air"], air: ["ground"] } })
 *
 * const Root = Schema.defineRoot("Game")
 * const Game = Schema.bind(Schema.fragment({ components: { Contact } }), Root)
 * const gravity = 0.5
 *
 * const Spawn = Game.System("Game/Spawn", { commands: Command.allow(Command.spawns(Contact)) }, ({ commands }) => {
 *   commands.spawn(Game.Command.spawn([Contact, { _tag: "ground", platform: null }]))
 * })
 * const Jump = Game.System("Game/Jump", {
 *   queries: { bodies: Game.Query({ selection: { contact: Game.Query.write(Contact) } }) }
 * }, ({ queries }) => {
 *   for (const { count, contact } of queries.bodies.each()) {
 *     for (let i = 0; i < count; i++) {
 *       contact.transition(i, { from: "ground", to: "air", data: { vy: 12, coyote: 0 } })
 *       contact.update(i, { state: "air", data: (air) => ({ ...air, vy: air.vy - gravity }) })
 *     }
 *   }
 * })
 * ```
 */
export const EntityState = <
  const Name extends string,
  const States extends StateDefinitions,
  const Transitions extends StateTransitions<States> | undefined = undefined
>(
  name: Name,
  states: States & CheckedStates<States, "an entity state needs at least one state">,
  options?: {
    readonly transitions: CheckedTransitions<States, Transitions>
  }
): Named<Name, EntityStateDescriptor<Name, States, Transitions>> => {
  const descriptor = {
    ...makeConstructedDescriptor("component", name, stateCodec(states)),
    states,
    transitions: options?.transitions
  }
  Object.defineProperty(descriptor, entityStateAttachSymbol, { value: entityStateRuntime, enumerable: false })
  return descriptor as never
}

/** Whether a descriptor was built with {@link EntityState}. */
export const isEntityState = (
  descriptor: Descriptor.Any
): descriptor is EntityStateDescriptor<string, StateDefinitions, StateTransitions<StateDefinitions> | undefined> =>
  "states" in descriptor

/**
 * Defines a saved resource: one world-level value (a score, a level, the
 * game's settings) validated by a schema the game brings (see
 * {@link ConstructedComponent}). Raw values given to `Game.Runtime.make`,
 * `setRaw`, and saved values are decoded by it, and snapshots save it
 * through its `"~encode"`.
 *
 * Every resource is either this or {@link TransientResource}: use this for
 * what a save must keep. Resources are singleton world data that systems
 * request explicitly; per-entity data is a component. The options are
 * {@link ResourceOptions}: `meta` for each field's unit, range, and hint
 * ({@link FieldMeta}).
 *
 * @example
 * ```ts
 * const Gold = Descriptor.ConstructedResource(z.number().int().nonnegative())("Game/Gold")
 * ```
 */
export const ConstructedResource = <const S extends Codec<any, any>>(
  schema: S & CheckedCodec<S>
) => <const Name extends string, const Options extends ResourceOptions = {}>(
  name: Name,
  options?: Options & CheckedOptions<CodecType<S>, Options>
): Named<Name, ConstructedDescriptor<"resource", Name, CodecType<S>, CodecEncoded<S>, SchemaIssues>> =>
  withMeta(makeConstructedDescriptor("resource", name, schema), options?.meta) as never

/**
 * Defines a transient resource: one world-level value that snapshots skip,
 * with no schema. After a restore it takes the value the runtime was made
 * with (`Game.Runtime.make({ resources })`); a rewind (`runtime.checkpoint`)
 * still puts its value back.
 *
 * Every resource is either this or {@link ConstructedResource}. Use this for
 * per-frame input (`InputCapture.system` fills one each tick), caches, and
 * aggregates a system recomputes; when a save must keep the value, use
 * `ConstructedResource(schema)`. No lint can tell a resource that should
 * have been saved: a save round trip in a test (snapshot, restore, compare
 * the next ticks) catches it.
 *
 * @example
 * ```ts
 * const DeltaTime = Descriptor.TransientResource<number>()("Game/DeltaTime")
 * const Tuning = Descriptor.TransientResource<{ speed: number }>()("Game/Tuning", { meta: { speed: { unit: "px/s", range: [0, 400] } } })
 * ```
 */
export const TransientResource = <Value>(_name?: NameInSecondCall<"TransientResource">): CheckedValue<"resource", Value, <const Name extends string, const Options extends ResourceOptions = {}>(
  name: Name,
  options?: Options & CheckedOptions<Value, Options>
) => Named<Name, TransientDescriptor<"resource", Name, Value>>> =>
  ((name: string, options?: ResourceOptions) => withMeta(makeTransientDescriptor("resource", name), options?.meta)) as never

/**
 * Defines an event descriptor.
 *
 * Use event descriptors to model append-only messages flowing between systems
 * without exposing untyped channels.
 *
 * Events are per-reader streams, like change detection: each reading system
 * sees the events published since its own previous run, once, in emission
 * order. A system's events are published when it completes successfully, so
 * later systems in the same schedule see them, and a failed system publishes
 * nothing. Events are kept until every system that reads them has run (see
 * `Game.System.readEvent`).
 *
 * @example
 * ```ts
 * const Hit = Descriptor.Event<{ target: number; amount: number }>()("Game/Hit")
 * ```
 */
export const Event = <Value>(_name?: NameInSecondCall<"Event">): CheckedValue<"event", Value, <const Name extends string>(
  name: Name
) => Named<Name, Descriptor<"event", Name, Value>>> => ((name: string) => {
  const descriptor = makeDescriptor("event", name)
  Object.defineProperty(descriptor, eventAttachSymbol, { value: attachRuntimeEvents, enumerable: false })
  return descriptor
}) as never

/**
 * Defines a service descriptor.
 *
 * Services are the dependency-injection side of the system model, similar to
 * Effect environment entries.
 *
 * Use them for capabilities owned by the host instead of the ECS world:
 * render/audio bridges, logs, storage, or network clients. Simulation time
 * is `Clock` and randomness is the `Random` resource, not services. Systems request them explicitly with
 * `Game.System.service(...)` (or `Game.System.consumeService(...)` for the
 * one system that drains it), and the runtime provides them through
 * `Game.Runtime.services(...)`. A service's effects (a sound played, a
 * request sent, a value stored) are not rolled back when the system fails.
 *
 * @example
 * ```ts
 * // Describe one host capability the runtime must provide.
 * const Logger = Descriptor.Service<{ log: (message: string) => void }>()("Game/Logger")
 * ```
 */
export const Service = <Value>(_name?: NameInSecondCall<"Service">): CheckedValue<"service", Value, <const Name extends string>(
  name: Name
) => Named<Name, Descriptor<"service", Name, Value>>> => ((name: string) => makeDescriptor("service", name)) as never

/**
 * Checks whether one descriptor is transient (skipped by snapshots).
 */
export const isTransient = (descriptor: Descriptor.Any): descriptor is Descriptor.AnyTransient =>
  "transient" in descriptor && descriptor.transient === true

/**
 * Checks whether one descriptor is validated by a schema.
 */
export const hasConstructor = (descriptor: Descriptor.Any): descriptor is Descriptor.AnyConstructed =>
  constructionKey in descriptor

/** What {@link Hierarchy} and {@link Relation} return: the edge `relation`, and `related`, its reverse. */
type RelationPair<Name extends string, RelatedName extends string, Kind extends RelationKind> = {
  readonly relation: RelationDefinition<Name, RelatedName, Kind, PairBrand<Name, RelatedName, Kind>>
  readonly related: RelatedDefinition<RelatedName, Name, Kind, PairBrand<Name, RelatedName, Kind>>
}

/**
 * Defines the canonical parent/children relationship pair.
 *
 * The returned `relation` is the source-of-truth edge component, while
 * `related` is the reverse collection maintained by the runtime.
 *
 * Use hierarchy when the relationship must support ordered children,
 * ancestor/descendant traversal, and linked recursive despawn (children
 * despawn with their parent, so no edge is reported dropped). Use
 * `Game.EntityScope(...)` instead when entities only share a lifetime (a
 * level, a menu) and need no tree, order, or traversal.
 */
export const Hierarchy = <const Name extends string, const RelatedName extends string>(
  name: Name,
  relatedName: RelatedName
): Named<Name | RelatedName, RelationPair<Name, RelatedName, "hierarchy">> => makePair("hierarchy", name, relatedName) as never

/**
 * Defines a general relationship pair with direct edges and reverse lookups.
 *
 * Use a general relation when you need direct source -> target edges plus
 * reverse lookup, but not hierarchy-only behavior such as tree traversal or
 * child reordering.
 *
 * When a target despawns, every edge to it is dropped and its sources stay;
 * a system reads `Game.System.readDroppedRelations(relation)` to react (a
 * chaser picks a new target) instead of checking the target each tick.
 */
export const Relation = <const Name extends string, const RelatedName extends string>(
  name: Name,
  relatedName: RelatedName
): Named<Name | RelatedName, RelationPair<Name, RelatedName, "relation">> => makePair("relation", name, relatedName) as never
/** Whether a descriptor was declared with Structure-of-Arrays fields. */
export const isStruct = (descriptor: Descriptor.Any): descriptor is Descriptor.Any & StructDescriptor =>
  structFieldsKey in descriptor

import type { CompareNum } from "./internal/numbers.ts"
import type { Construction } from "./internal/schema.ts"
import type { PairBrand, RelatedDefinition, RelationDefinition, RelationKind } from "./internal/modules/Relation.ts"
import {
  construction,
  constructionKey,
  isProvenNumericCodec,
  isStandardSchema,
  provenNumericKey,
  structCodec,
  structFieldNumericKey,
  structFieldsKey,
  tagSchema
} from "./internal/schema.ts"
import { withMeta } from "./internal/meta.ts"
import { entityStateAttachSymbol, eventAttachSymbol } from "./internal/featureSymbols.ts"
import { entityStateRuntime } from "./internal/queryEntityState.ts"
import { attachRuntimeEvents } from "./internal/runtimeEvents.ts"
import { makePair } from "./internal/relations.ts"
import { stateCodec } from "./internal/states.ts"
