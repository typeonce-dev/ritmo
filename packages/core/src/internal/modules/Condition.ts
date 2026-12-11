/**
 * Implementation of the public `Condition` module. `src/Condition.ts` re-exports
 * its types, and only the values that have no `Game.*` twin.
 */
import type { Descriptor } from "../../Descriptor.ts"
import * as Inspector from "./Inspector.ts"
import type * as Machine from "./Machine.ts"
import type * as Query from "./Query.ts"
import type { Schema } from "../../Schema.ts"
import type * as System from "./System.ts"

type AnyQuery = Query.Query.Any<any>

/** Access categories a check may declare. */
export interface CheckAccessInput {
  readonly queries?: Record<string, AnyQuery>
  readonly resources?: Record<string, CheckResourceAccess>
  readonly machines?: Record<string, Machine.MachineRead>
}

/** Accepted at the constraint so `ExactCheckAccess` can reject the last two with a message naming the fix. */
type CheckResourceAccess =
  | System.ResourceRead<Descriptor<"resource", string, any>>
  | System.ResourceChanged<Descriptor<"resource", string, any>>
  | System.ResourceWrite<Descriptor<"resource", string, any>>

/** A check reads committed values and owns no cursor: `changedResource` and `writeResource` slots become a message naming the fix. */
type CheckResources<Resources> = {
  readonly [K in keyof Resources]: Resources[K] extends { readonly mode: "changed" }
    ? "changedResource consumes a per-reader cursor, which a check does not have: use Game.System.readResource here, and changedResource in the gated system"
    : Resources[K] extends { readonly mode: "write" }
      ? "a check cannot write resources: use Game.System.readResource"
      : Resources[K]
}

type QueryWriteAccess<Q extends AnyQuery> =
  Extract<Q["selection"][keyof Q["selection"]], { readonly mode: "write" }>

/** A query a check may read: no write slots and no `added`/`changed` filters. */
type StatelessQuery<Q extends AnyQuery> =
  [QueryWriteAccess<Q>] extends [never]
    ? Q["filters"] extends readonly []
      ? Q
      : "a check owns no cursor and cannot use added/changed query filters: use a stateless query here, and filter on changes in the gated system"
    : "a check only reads: select with Game.Query.read (or optional) instead of Game.Query.write"

type StatelessQueries<Queries extends Record<string, AnyQuery>> = {
  readonly [K in keyof Queries]: StatelessQuery<Queries[K]>
}

/**
 * Rejects categories a check may not declare (events, services, removed and
 * despawned reads, ...) and queries that write or filter on changes.
 */
export type ExactCheckAccess<Access extends CheckAccessInput> = Access & {
  readonly [Key in Exclude<keyof Access, keyof CheckAccessInput>]:
    `${Key & string} is not a check spec key: a check reads committed values without a cursor and accepts only queries, resources, or machines`
} & {
  readonly queries?: Access["queries"] extends Record<string, AnyQuery>
    ? StatelessQueries<Access["queries"]>
    : never
  readonly resources?: CheckResources<Access["resources"]>
}

/** What a check's predicate sees: its declared resources, machines, and queries, read-only. */
export type CheckContext<Spec extends System.AnySystemSpec> = Pick<
  System.SystemContext<Spec>,
  "queries" | "resources" | "machines"
>

/**
 * Builds a check for a known schema. `Game.Condition.check(...)` supplies the
 * schema and root from the bound game.
 */
export const check = <
  S extends Schema.Any,
  const Name extends string,
  const Access extends CheckAccessInput,
  Root = unknown
>(
  schema: S,
  name: Name,
  spec: ExactCheckAccess<Access>,
  predicate: (context: CheckContext<System.SystemSpec<S, Access, Root>>) => boolean
): Machine.CheckCondition<Root, System.SystemAccessNeeds<Access>> => {
  const projection = Inspector.make(name, { schema, ...spec } as never, predicate as never)
  return {
    kind: "check",
    name,
    projection,
    requirements: projection.requirements
  }
}
