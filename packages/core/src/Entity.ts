/**
 * Entity identities, proofs, and long-lived handles.
 *
 * This module defines the nominal entity reference types used across queries,
 * commands, relations, and lookup APIs.
 *
 * In practical game code, it separates short-lived "current runtime entity"
 * identity from durable references that may survive across frames inside
 * components, resources, or events. That distinction is essential for keeping
 * liveness uncertainty explicit instead of pretending a saved reference proves
 * the entity still exists.
 *
 * @example
 * ```ts
 * declare const playerId: Entity.EntityId<typeof Game.schema, typeof Root>
 * // ---cut---
 * // Turn a current frame entity id into a durable reference.
 * const handle = Game.Entity.handle(playerId)
 *
 * // Add an intent when later resolution should require one component proof.
 * const positioned = Game.Entity.handle(playerId, Position)
 * ```
 *
 * @module Entity
 * @docGroup runtime
 *
 * @groupDescription Namespaces
 * Entity-specific proof helpers that refine ids and handles through descriptor evidence.
 *
 * @groupDescription Interfaces
 * Public contracts for current-runtime ids and long-lived storage-safe handles.
 *
 * @groupDescription Type Aliases
 * Shared nominal entity identities, handle shapes, and proof helpers.
 *
 * @groupDescription Functions
 * `isHandle`, the guard for stored handles. A game makes handles with
 * `Game.Entity.handle(...)` and reads their id with `Game.Entity.id(...)`.
 */
export type * from "./internal/modules/Entity.ts"
export { isHandle } from "./internal/modules/Entity.ts"
