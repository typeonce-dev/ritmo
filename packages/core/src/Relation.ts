/**
 * Relationship definitions, traversal helpers, and mutation failures.
 *
 * Relations model directed entity links plus the explicit error surfaces used
 * when those links cannot be created or traversed.
 *
 * Use this module when plain components are not enough to express structure:
 * parent/child scene trees, targeting links, ownership chains, attachments, or
 * any other graph edge that should stay first-class and queryable in the ECS.
 *
 * @example
 * ```ts
 * // Relations are defined with Descriptor.Hierarchy and Descriptor.Relation.
 * const { relation: ChildOf } = Descriptor.Hierarchy("Game/ChildOf", "Game/Children")
 * const { relation: Targeting } = Descriptor.Relation("Game/Targeting", "Game/TargetedBy")
 * ```
 *
 * This module holds the types; a game reads relations in a query with
 * `Game.Query.readRelation` and its siblings.
 *
 * @module Relation
 * @docGroup core
 *
 * @groupDescription Namespaces
 * Grouped relation helper types for edges, pairs, and traversal proofs.
 *
 * @groupDescription Interfaces
 * Public relation contracts and traversal view shapes.
 *
 * @groupDescription Type Aliases
 * Shared relation descriptor, edge, and traversal helper types.
 */
export type * from "./internal/modules/Relation.ts"
