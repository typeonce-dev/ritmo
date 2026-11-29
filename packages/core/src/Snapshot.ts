/**
 * Save and load the world as plain data.
 *
 * `runtime.snapshot()` captures entities (with their ids), component values,
 * relation edges, resources, committed state-machine values, and the next
 * states queued for the following `applyStateTransitions`, keyed by
 * descriptor, relation, and machine names. A bound schema guarantees those
 * names are unique, so they are stable save keys. Each value is saved in its
 * schema's saved form: a schema with a `"~encode"` (an `Option`, a `Map`)
 * encodes it, and any other value is saved as it is. The result is plain
 * data, ready for any store; turning it into text (`JSON.stringify`, or your
 * schema library's JSON string schema) is the game's choice. It is a
 * `Result`, because a `"~encode"` can fail.
 *
 * `runtime.restore(data)` accepts `unknown`, because saved data comes from
 * outside the program, and validates it before touching the world: shape,
 * unknown names, every component and resource value (decoded by its
 * descriptor's schema), relation edges, and machine states (decoded by their
 * state schemas). On failure the world is unchanged, and the error carries
 * the schema library's issues.
 *
 * Both methods exist only when every component and resource in the schema is
 * either constructed with a schema (`Descriptor.ConstructedComponent(schema)`)
 * or transient (`Descriptor.TransientComponent<T>()`, which is not saved).
 * Otherwise calling them is a compile error naming the descriptors without a
 * schema, so no unvalidated value can enter the world through a save file.
 *
 * A load leaves nothing of the world it replaced, so the same save restored
 * in two runtimes gives the same world, whatever each held before (peers of
 * a networked game rely on it):
 *
 * - The saved entities are spawned with their original ids, and readers see
 *   them as added. The next id is the save's too, so both runtimes allocate
 *   the same ids from then on.
 * - Nothing about the replaced world is published: no removal or despawn of
 *   its entities, and none of the events, transition events, or relation
 *   failures it published reaches a reader. A system or inspector that read
 *   any of these before the load finds nothing from before it, and its next
 *   read reports `lagged()`: it missed everything, so it rebuilds what it
 *   mirrored from queries (a render sync rebuilds its nodes). A reader whose
 *   first run comes after the load missed nothing and is not lagged.
 * - Every transient resource, and every resource and machine the save does
 *   not hold, takes the value the runtime was made with
 *   (`Game.Runtime.make({ resources, machines })`), or has none when it was
 *   made without one. A transient resource a capture system fills each tick
 *   (`InputCapture.system`) is filled again by that system's next run; a game
 *   that keeps anything else in one sets it again after the load. Transient
 *   components are absent from restored entities.
 * - Next states queued for the following `applyStateTransitions` are saved,
 *   and `restore` queues them again. Queued commands cannot be saved (a
 *   command is a function), so `snapshot()` and `checksum()` fail with
 *   `QueuedCommands` while one is queued: end the tick with
 *   `Game.Schedule.applyDeferred()`. Events the host sent with
 *   `runtime.send` and no system has read yet are kept, since they are input
 *   that has not been handled.
 *
 * A save is not a rewind: to go back a few ticks in memory and run them
 * again (rollback netcode, prediction), use `runtime.checkpoint` and
 * `runtime.rewind` (see the `Checkpoint` module), which keep ids, queued
 * commands, and every reader's position. To compare worlds, use
 * `runtime.checksum()`: a snapshot's JSON lists an entity's components in
 * the order they were added, so equal worlds can serialize differently.
 *
 * When the game's save format changes, give the runtime its migrations
 * (`Game.Runtime.make({ saves: Snapshot.migrations(...) })`): saves carry a
 * `gameVersion`, and `restore` upgrades older ones step by step before
 * validating them.
 *
 * @module Snapshot
 * @docGroup runtime
 *
 * @example
 * ```ts
 * const saved = runtime.snapshot()
 * if (saved.ok) localStorage.setItem("save", JSON.stringify(saved.value))
 *
 * const restored = runtime.restore(JSON.parse(localStorage.getItem("save") ?? "null"))
 * if (!restored.ok) {
 *   console.error(restored.error)
 * }
 * ```
 */
import type { ConstructedDescriptor, Descriptor, SchemaIssues, TransientDescriptor } from "./Descriptor.ts"
import { constructionOf } from "./internal/schema.ts"
import * as Result from "./Result.ts"
import type { Schema } from "./Schema.ts"

// Loadable: transient, or constructed with a schema.
type UnvalidatedName<D> = D extends TransientDescriptor<any, any, any> ? never
  : D extends Descriptor.AnyConstructed ? never
  : D extends Descriptor.Any ? D["name"]
  : never

type UnvalidatedIn<R> = { readonly [K in keyof R]: UnvalidatedName<R[K]> }[keyof R]

/**
 * Names of the schema's components and resources that a snapshot could not
 * validate on load: neither transient nor constructed with a schema.
 */
export type Unvalidated<S extends Schema.Any> = UnvalidatedIn<S["components"]> | UnvalidatedIn<S["resources"]>

/**
 * The `snapshot`/`restore` member type for schema `S`.
 *
 * When some component or resource is neither constructed nor transient, the
 * member is an object with no call signature, so calling it fails to compile
 * and the error lists each descriptor to fix, for example
 * `{ "Game/Position needs a schema": "..." }`.
 */
export type Gate<S extends Schema.Any, Method> = Unvalidated<S> extends infer Names extends string
  ? [Names] extends [never] ? Method
  : { readonly [Name in Names as `${Name} needs a schema`]: "Use a Constructed* descriptor given a Standard Schema (validated on load) or a Transient* one (not saved)" }
  : never

/** One entity in a {@link WorldSnapshot}. Transient components are left out. */
export interface EntitySnapshot {
  readonly id: number
  /** Component values by descriptor name. */
  readonly components: Readonly<Record<string, unknown>>
}

/**
 * The snapshot format version `snapshot()` writes and `restore()` accepts.
 * Version 1 had no scope membership; restoring one would leave every scoped
 * entity outside its scope. Version 2 saved a machine as its state's name
 * (`"Playing"`), where version 3 saves the state with its fields
 * (`{ _tag: "Playing", level: 2 }`). Older versions are rejected
 * (`UnsupportedVersion`), before `Snapshot.migrations` run.
 *
 * A version 2 save from a game with no machines is a version 3 save with
 * the old number: set `version: 3` before `restore`. A game with machines
 * also rewrites each machine name to `{ _tag: name }`, adding the fields of
 * states that have them. A version 3 save written before queued next states
 * were saved has no `nextStates`, and loads with nothing queued.
 */
export const version = 3

/**
 * A next state queued in a {@link WorldSnapshot}, applied by the following
 * `applyStateTransitions` of the runtime that restores it, as in the one
 * that wrote it.
 */
export interface NextStateSnapshot {
  /** The queued state's name in `_tag`, next to its fields, in the machine's saved form. */
  readonly state: unknown
  /** Queued with `setIfChanged`: skipped when it equals the committed value. */
  readonly ifChanged: boolean
  /** Queued with `transition`: the state the move must still start from when it is applied. */
  readonly from?: string
}

/** What `runtime.snapshot()` writes and `runtime.restore(...)` reads: the world as plain data. */
export interface WorldSnapshot {
  readonly version: typeof version
  /**
   * The game's own save version: the last `Snapshot.migration` the runtime
   * that wrote it was given (0 without migrations, and for saves written
   * before game versions existed).
   */
  readonly gameVersion: number
  /**
   * The pinned schema fingerprint of the game version that wrote this save
   * (present when the runtime was created with `saves: Snapshot.migrations(...)`).
   * `restore` checks it against the fingerprint pinned for `gameVersion` so
   * overwriting a fingerprint without adding a migration step fails on load.
   */
  readonly schema?: string
  /** The next id the runtime will allocate. */
  readonly nextEntity: number
  readonly entities: ReadonlyArray<EntitySnapshot>
  /**
   * Per relation name: `[target, sources]` pairs, sorted by target id
   * whatever order the targets were related in, so the same world always
   * writes the same save. Each target's sources keep the order they were
   * related in (a hierarchy's child order).
   */
  readonly relations: Readonly<Record<string, ReadonlyArray<readonly [number, ReadonlyArray<number>]>>>
  /** Resource values by descriptor name. */
  readonly resources: Readonly<Record<string, unknown>>
  /**
   * Committed machine values by machine name: the state's name in `_tag`,
   * next to its fields. `restore` decodes each with the machine's state
   * schemas.
   */
  readonly machines: Readonly<Record<string, unknown>>
  /**
   * Next states queued for the following `applyStateTransitions`, by machine
   * name. A save written before queued states were saved has none: `restore`
   * reads it as nothing queued.
   */
  readonly nextStates: Readonly<Record<string, NextStateSnapshot>>
  /**
   * Entity scope membership: per scope name, the ids of the entities spawned
   * into it (`commands.spawnIn`), so `despawnScope` still finds them after a
   * restore. An entity is in at most one scope.
   */
  readonly scopes: Readonly<Record<string, ReadonlyArray<number>>>
}

/**
 * Why `runtime.snapshot()` could not save the world: commands still queued,
 * or a value its schema's `"~encode"` rejected.
 */
export type SnapshotError =
  /**
   * `count` commands are queued for a marker that has not run: a command is
   * a function, which no save can hold, so a world loaded from this save
   * would run differently. End the tick's schedule with
   * `Game.Schedule.applyDeferred()` (or `applyStateTransitions(...)`), and
   * take the save after it.
   */
  | { readonly _tag: "QueuedCommands"; readonly count: number }
  | { readonly _tag: "UnencodableComponent"; readonly entityId: number; readonly name: string; readonly error: SchemaIssues }
  | { readonly _tag: "UnencodableResource"; readonly name: string; readonly error: SchemaIssues }
  | { readonly _tag: "UnencodableMachineState"; readonly name: string; readonly error: SchemaIssues }
  /** A queued next state its machine's state schema rejected. */
  | { readonly _tag: "UnencodableNextState"; readonly name: string; readonly error: SchemaIssues }

/**
 * Why a snapshot could not be restored.
 */
export type RestoreError =
  | { readonly _tag: "InvalidSnapshot"; readonly path: string }
  | { readonly _tag: "UnsupportedVersion"; readonly version: unknown }
  /** A save written by a newer game than this runtime's migrations reach. */
  | { readonly _tag: "NewerGameVersion"; readonly gameVersion: number; readonly latest: number }
  /**
   * A save whose `schema` fingerprint does not match the fingerprint pinned for
   * its `gameVersion` in `Snapshot.migrations`: a shape changed and its
   * fingerprint was overwritten instead of adding the next migration step.
   */
  | { readonly _tag: "SaveSchemaMismatch"; readonly gameVersion: number; readonly expected: string; readonly actual: string }
  | { readonly _tag: "UnknownComponent"; readonly entityId: number; readonly name: string }
  | { readonly _tag: "InvalidComponent"; readonly entityId: number; readonly name: string; readonly error: SchemaIssues }
  /** A saved entity holds `requiredBy` but lacks `name`, which `Schema.requires` says it needs. */
  | { readonly _tag: "MissingRequiredComponent"; readonly entityId: number; readonly name: string; readonly requiredBy: string }
  | { readonly _tag: "UnknownResource"; readonly name: string }
  | { readonly _tag: "InvalidResource"; readonly name: string; readonly error: SchemaIssues }
  | { readonly _tag: "UnknownRelation"; readonly name: string }
  | { readonly _tag: "InvalidRelation"; readonly name: string; readonly sourceId: number; readonly targetId: number }
  | { readonly _tag: "UnknownMachine"; readonly name: string }
  /** A saved machine value that is not one of its states with that state's data; each issue's `path` says where. */
  | { readonly _tag: "InvalidMachineState"; readonly name: string; readonly error: SchemaIssues }
  /**
   * A saved sub-state value, committed (`machines`) or queued (`nextStates`),
   * while its parent machine is not in the state the sub-state exists in.
   */
  | { readonly _tag: "InactiveSubState"; readonly name: string; readonly parent: string; readonly requires: string }
  /**
   * A queued next state that is not one of its machine's states with that
   * state's data, or a move its machine's `transitions` graph does not allow
   * (a queued state without `from`, on a machine that declares one); each
   * issue's `path` says where.
   */
  | { readonly _tag: "InvalidNextState"; readonly name: string; readonly error: SchemaIssues }
  | { readonly _tag: "DuplicateEntity"; readonly entityId: number }
  /** A scope name that no `Game.EntityScope(...)` of this game defines. */
  | { readonly _tag: "UnknownScope"; readonly name: string }
  /** A scope member that is not a saved entity, or is already in another scope. */
  | { readonly _tag: "InvalidScope"; readonly name: string; readonly entityId: number }
  | { readonly _tag: "UnvalidatedDescriptor"; readonly name: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isEntityId = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0

const invalid = (path: string) => Result.failure<RestoreError>({ _tag: "InvalidSnapshot", path })

/**
 * Checks the structure of untrusted snapshot data. Names and values are
 * checked against the schema by the runtime.
 */
export const parse = (data: unknown): Result.Result<WorldSnapshot, RestoreError> => {
  if (!isRecord(data)) return invalid("$")
  if (data["version"] !== version) return Result.failure({ _tag: "UnsupportedVersion", version: data["version"] })
  const gameVersion = data["gameVersion"] ?? 0
  if (typeof gameVersion !== "number" || !Number.isSafeInteger(gameVersion) || gameVersion < 0) return invalid("$.gameVersion")
  const schema = data["schema"]
  if (schema !== undefined && (typeof schema !== "string" || schema.length === 0)) return invalid("$.schema")
  if (!isEntityId(data["nextEntity"])) return invalid("$.nextEntity")
  const entities = data["entities"]
  if (!Array.isArray(entities)) return invalid("$.entities")
  for (const [index, entity] of entities.entries()) {
    if (!isRecord(entity) || !isEntityId(entity["id"])) return invalid(`$.entities[${index}].id`)
    if (!isRecord(entity["components"])) return invalid(`$.entities[${index}].components`)
  }
  const relations = data["relations"]
  if (!isRecord(relations)) return invalid("$.relations")
  for (const [name, edges] of Object.entries(relations)) {
    if (!Array.isArray(edges)) return invalid(`$.relations.${name}`)
    for (const [index, edge] of edges.entries()) {
      const valid = Array.isArray(edge)
        && edge.length === 2
        && isEntityId(edge[0])
        && Array.isArray(edge[1])
        && edge[1].every(isEntityId)
      if (!valid) return invalid(`$.relations.${name}[${index}]`)
    }
  }
  if (!isRecord(data["resources"])) return invalid("$.resources")
  if (!isRecord(data["machines"])) return invalid("$.machines")
  const nextStates = data["nextStates"] ?? {}
  if (!isRecord(nextStates)) return invalid("$.nextStates")
  for (const [name, next] of Object.entries(nextStates)) {
    const valid = isRecord(next)
      && Object.hasOwn(next, "state")
      && typeof next["ifChanged"] === "boolean"
      && (next["from"] === undefined || typeof next["from"] === "string")
      // `transition` never skips an unchanged value.
      && !(next["ifChanged"] === true && next["from"] !== undefined)
    if (!valid) return invalid(`$.nextStates.${name}`)
  }
  const scopes = data["scopes"]
  if (!isRecord(scopes)) return invalid("$.scopes")
  for (const [name, members] of Object.entries(scopes)) {
    if (!Array.isArray(members) || !members.every(isEntityId)) return invalid(`$.scopes.${name}`)
  }
  return Result.success({ ...data, gameVersion, nextStates } as unknown as WorldSnapshot)
}

/**
 * One step of a game's save format: turns a save of version `to - 1` into
 * version `to` with target schema fingerprint `schema`. A pure function on the
 * save's plain data, tested like one.
 */
export interface Migration<To extends number = number, SchemaHash extends string = string> {
  readonly to: To
  /** The literal schema fingerprint produced by this migration step. */
  readonly schema: SchemaHash
  readonly migrate: (save: WorldSnapshot) => WorldSnapshot
}

/** A game's save migrations, given to `Game.Runtime.make({ saves })`. Built with {@link migrations}. */
export interface Migrations<Latest extends number = number> {
  readonly kind: "SnapshotMigrations"
  /** The literal fingerprint of version 0 (before any migration steps). */
  readonly initial: string
  /** The literal fingerprint of the latest version (`steps.at(-1)?.schema ?? initial`). Checked by `ritmo-devtools lint`. */
  readonly schema: string
  /** The game version `snapshot()` writes. */
  readonly latest: Latest
  readonly steps: ReadonlyArray<Migration>
}

type ValidMigrationVersion<To extends number> =
  number extends To ? "migration version must be a literal positive whole number (1, 2, 3, ...)"
  : `${To}` extends "0" | `-${string}` | `${string}.${string}` | `${string}e${string}`
    ? "migration version must be a literal positive whole number (1, 2, 3, ...)"
    : To

/**
 * Declares the step that upgrades saves to game version `to` (from `to - 1`),
 * tied to the literal schema fingerprint `schema` produced by that step.
 *
 * @example
 * ```ts
 * Snapshot.migration(2, "b2c3d4e5f6071829", (save) => ({ ...save, resources: { ...save.resources, "Town/Gold": 0 } }))
 * ```
 */
export const migration = <const To extends number, const SchemaHash extends string>(
  to: ValidMigrationVersion<To>,
  schema: ValidFingerprint<SchemaHash>,
  migrate: (save: WorldSnapshot) => WorldSnapshot
): Migration<To, SchemaHash> => ({ to: to as To, schema: schema as SchemaHash, migrate })

type Last<Steps extends ReadonlyArray<Migration>> =
  Steps extends readonly [] ? 0
  : Steps extends readonly [...Array<unknown>, infer L extends Migration] ? L["to"]
  : number

/** `unknown` when steps are numbered 1, 2, 3, ... in order and each step introduces a distinct literal schema fingerprint; otherwise the message naming what is wrong. */
type Consecutive<Steps, Seen extends string, Count extends Array<0> = []> =
  Steps extends readonly [infer Head extends Migration, ...infer Tail]
    ? number extends Head["to"]
      ? { readonly __fixMigrations__: "migration numbers must be literal whole numbers (1, 2, 3, ...): write the version number directly" }
    : Head["to"] extends [...Count, 0]["length"]
      ? Head["schema"] extends Seen
        ? { readonly __fixMigrations__: `migration ${Head["to"]} reuses schema fingerprint "${Head["schema"]}": each migration step must pin the new schema fingerprint produced by that change` }
        : Consecutive<Tail, Seen | Head["schema"], [...Count, 0]>
    : { readonly __fixMigrations__: `migration ${Head["to"]} is listed where migration ${[...Count, 0]["length"]} belongs: number migrations 1, 2, 3, ... in order` }
    : unknown

type ValidFingerprint<F extends string> =
  string extends F
    ? "Snapshot.migrations needs the literal schema fingerprint string printed by ritmo-devtools lint (e.g. \"a1b2c3d4e5f60718\"), never a computed expression"
    : F extends ""
      ? "Snapshot.migrations needs a non-empty literal schema fingerprint string (run ritmo-devtools lint to see the current one)"
      : F

/**
 * A game's save migrations: `initial` pins the literal schema fingerprint of
 * version 0, and each `Snapshot.migration(to, schema, migrate)` step pins the
 * distinct literal fingerprint produced by version `to` (older steps keep their
 * old fingerprints). Pass them to `Game.Runtime.make({ saves })`: `snapshot()`
 * stamps the latest version and fingerprint, `restore(data)` checks each saved
 * version's fingerprint and runs every later step in order, and
 * `ritmo-devtools lint` fails with `save-schema-changed` when any saved shape
 * changes without adding the next migration step.
 *
 * @example
 * ```ts
 * declare const renameGold: (save: Snapshot.WorldSnapshot) => Snapshot.WorldSnapshot
 * declare const raw: unknown
 * // ---cut---
 * const runtime = Game.Runtime.make({
 *   services,
 *   saves: Snapshot.migrations(
 *     "a1b2c3d4e5f60718",
 *     Snapshot.migration(1, "b2c3d4e5f6071829", (save) => ({ ...save, scopes: {} })),
 *     Snapshot.migration(2, "c3d4e5f60718293a", renameGold)
 *   )
 * }).value
 * runtime.restore(raw)
 * ```
 */
export const migrations = <
  const InitialSchema extends string,
  const Steps extends ReadonlyArray<Migration>
>(
  initial: ValidFingerprint<InitialSchema>,
  ...steps: Steps & Consecutive<Steps, InitialSchema>
): Migrations<Last<Steps>> => {
  const initialFingerprint = initial as string
  const seen = new Set<string>([initialFingerprint])
  steps.forEach((step, index) => {
    if (step.to !== index + 1) {
      throw new Error(`migration ${step.to} is listed where migration ${index + 1} belongs: number migrations 1, 2, 3, ... in order`)
    }
    if (step.schema.length === 0 || seen.has(step.schema)) {
      throw new Error(`migration ${step.to} reuses or omits schema fingerprint "${step.schema}": each step must pin a distinct non-empty fingerprint`)
    }
    seen.add(step.schema)
  })
  const latestSchema = steps.length === 0 ? initialFingerprint : steps[steps.length - 1]!.schema
  return { kind: "SnapshotMigrations", initial: initialFingerprint, schema: latestSchema, latest: steps.length as Last<Steps>, steps }
}

/**
 * Decodes one constructed resource from a {@link WorldSnapshot} through its
 * descriptor's schema, returning `undefined` when the snapshot does not hold
 * it. Use this instead of casting `snapshot.resources[name]`.
 */
export const resource = <D extends ConstructedDescriptor<"resource", string, any, any, any>>(
  snapshot: WorldSnapshot,
  descriptor: D
): Result.Result<Descriptor.Value<D> | undefined, SchemaIssues> => {
  if (!Object.prototype.hasOwnProperty.call(snapshot.resources, descriptor.name)) {
    return Result.success(undefined)
  }
  const constructed = constructionOf(descriptor)
  if (constructed === undefined) return Result.success(snapshot.resources[descriptor.name] as Descriptor.Value<D>)
  const decoded = constructed.decode(snapshot.resources[descriptor.name])
  return decoded.ok
    ? Result.success(decoded.value as Descriptor.Value<D>)
    : Result.failure(decoded.error)
}

/** One entity's decoded component value from {@link components}. */
export interface SnapshotComponentEntry<Value> {
  readonly id: number
  readonly value: Value
}

/** Why decoding one entity's component in {@link components} failed. */
export interface SnapshotComponentError {
  readonly entityId: number
  readonly error: SchemaIssues
}

/**
 * Decodes every entity's value for one constructed component from a
 * {@link WorldSnapshot} through its descriptor's schema. Use this instead of
 * casting `snapshot.entities[i].components[name]`.
 */
export const components = <D extends ConstructedDescriptor<"component", string, any, any, any>>(
  snapshot: WorldSnapshot,
  descriptor: D
): Result.Result<ReadonlyArray<SnapshotComponentEntry<Descriptor.Value<D>>>, SnapshotComponentError> => {
  const constructed = constructionOf(descriptor)
  const out: Array<SnapshotComponentEntry<Descriptor.Value<D>>> = []
  for (const entity of snapshot.entities) {
    if (!Object.prototype.hasOwnProperty.call(entity.components, descriptor.name)) continue
    const raw = entity.components[descriptor.name]
    if (constructed === undefined) {
      out.push({ id: entity.id, value: raw as Descriptor.Value<D> })
      continue
    }
    const decoded = constructed.decode(raw)
    if (!decoded.ok) return Result.failure({ entityId: entity.id, error: decoded.error })
    out.push({ id: entity.id, value: decoded.value as Descriptor.Value<D> })
  }
  return Result.success(out)
}
