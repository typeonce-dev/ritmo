import * as Command from "@typeonce/ritmo/Command"
import * as Condition from "@typeonce/ritmo/Condition"
import * as Entity from "@typeonce/ritmo/Entity"
import * as EntityScope from "@typeonce/ritmo/EntityScope"
import * as Inspector from "@typeonce/ritmo/Inspector"
import * as Machine from "@typeonce/ritmo/Machine"
import * as Query from "@typeonce/ritmo/Query"
import * as Relation from "@typeonce/ritmo/Relation"
import * as Runtime from "@typeonce/ritmo/Runtime"
import * as Schedule from "@typeonce/ritmo/Schedule"
import * as System from "@typeonce/ritmo/System"
import { describe, expect, it } from "tstyche"

// A value a public module exports that `Game.*` also exposes is a second way
// to do one job, and the unbound one can silently do less (a raw
// `Runtime.make` tracks no sub-states, a raw `spawns` skips what a component
// requires). The modules keep the types; their values are reached through
// the bound game. `test/NoGameTwins.test.ts` derives the same list from a
// real `Game`, so a new twin fails there even before it is listed here.
describe("public core modules export no value that Game.* also exposes", () => {
  it("refuses each twin as a value and keeps its type", () => {
    // Runtime: Game.* holds these.
    // @ts-expect-error Property 'make' does not exist
    void Runtime.make
    // @ts-expect-error Property 'service' does not exist
    void Runtime.service
    // @ts-expect-error Property 'services' does not exist
    void Runtime.services
    // @ts-expect-error Property 'machine' does not exist
    void Runtime.machine
    // @ts-expect-error Property 'machines' does not exist
    void Runtime.machines
    // System: Game.* holds these.
    // @ts-expect-error Property 'System' does not exist
    void System.System
    // @ts-expect-error Property 'readResource' does not exist
    void System.readResource
    // @ts-expect-error Property 'writeResource' does not exist
    void System.writeResource
    // @ts-expect-error Property 'changedResource' does not exist
    void System.changedResource
    // @ts-expect-error Property 'readEvent' does not exist
    void System.readEvent
    // @ts-expect-error Property 'writeEvent' does not exist
    void System.writeEvent
    // @ts-expect-error Property 'thisTick' does not exist
    void System.thisTick
    // @ts-expect-error Property 'service' does not exist
    void System.service
    // @ts-expect-error Property 'consumeService' does not exist
    void System.consumeService
    // @ts-expect-error Property 'machine' does not exist
    void System.machine
    // @ts-expect-error Property 'updateMachine' does not exist
    void System.updateMachine
    // @ts-expect-error Property 'nextState' does not exist
    void System.nextState
    // @ts-expect-error Property 'readTransitionEvent' does not exist
    void System.readTransitionEvent
    // @ts-expect-error Property 'readTransition' does not exist
    void System.readTransition
    // @ts-expect-error Property 'readRemoved' does not exist
    void System.readRemoved
    // @ts-expect-error Property 'readDespawned' does not exist
    void System.readDespawned
    // @ts-expect-error Property 'readRelationFailures' does not exist
    void System.readRelationFailures
    // @ts-expect-error Property 'readDroppedRelations' does not exist
    void System.readDroppedRelations
    // Command: Game.* holds these.
    // @ts-expect-error Property 'commands' does not exist
    void Command.commands
    // @ts-expect-error Property 'spawns' does not exist
    void Command.spawns
    // @ts-expect-error Property 'inserts' does not exist
    void Command.inserts
    // @ts-expect-error Property 'removes' does not exist
    void Command.removes
    // @ts-expect-error Property 'despawns' does not exist
    void Command.despawns
    // @ts-expect-error Property 'despawnsScope' does not exist
    void Command.despawnsScope
    // @ts-expect-error Property 'relates' does not exist
    void Command.relates
    // @ts-expect-error Property 'spawn' does not exist
    void Command.spawn
    // @ts-expect-error Property 'extend' does not exist
    void Command.extend
    // @ts-expect-error Property 'entryRaw' does not exist
    void Command.entryRaw
    // @ts-expect-error Property 'relate' does not exist
    void Command.relate
    // Query: Game.* holds these.
    // @ts-expect-error Property 'Query' does not exist
    void Query.Query
    // @ts-expect-error Property 'read' does not exist
    void Query.read
    // @ts-expect-error Property 'write' does not exist
    void Query.write
    // @ts-expect-error Property 'optional' does not exist
    void Query.optional
    // @ts-expect-error Property 'added' does not exist
    void Query.added
    // @ts-expect-error Property 'changed' does not exist
    void Query.changed
    // @ts-expect-error Property 'anyOf' does not exist
    void Query.anyOf
    // Relation: Game.* holds these.
    // @ts-expect-error Property 'read' does not exist
    void Relation.read
    // @ts-expect-error Property 'optional' does not exist
    void Relation.optional
    // @ts-expect-error Property 'readRelated' does not exist
    void Relation.readRelated
    // @ts-expect-error Property 'optionalRelated' does not exist
    void Relation.optionalRelated
    // Schedule: Game.* holds these.
    // @ts-expect-error Property 'Schedule' does not exist
    void Schedule.Schedule
    // @ts-expect-error Property 'make' does not exist
    void Schedule.make
    // @ts-expect-error Property 'transitions' does not exist
    void Schedule.transitions
    // @ts-expect-error Property 'when' does not exist
    void Schedule.when
    // @ts-expect-error Property 'pauseWhile' does not exist
    void Schedule.pauseWhile
    // @ts-expect-error Property 'applyDeferred' does not exist
    void Schedule.applyDeferred
    // @ts-expect-error Property 'applyStateTransitions' does not exist
    void Schedule.applyStateTransitions
    // Condition: Game.* holds these.
    // @ts-expect-error Property 'check' does not exist
    void Condition.check
    // Machine: Game.* holds these.
    // @ts-expect-error Property 'inState' does not exist
    void Machine.inState
    // @ts-expect-error Property 'stateChanged' does not exist
    void Machine.stateChanged
    // @ts-expect-error Property 'not' does not exist
    void Machine.not
    // @ts-expect-error Property 'and' does not exist
    void Machine.and
    // @ts-expect-error Property 'or' does not exist
    void Machine.or
    // Entity: Game.* holds these.
    // @ts-expect-error Property 'handle' does not exist
    void Entity.handle
    // Inspector: Game.* holds these.
    // @ts-expect-error Property 'make' does not exist
    void Inspector.make
    // EntityScope: Game.* holds these.
    // @ts-expect-error Property 'make' does not exist
    void EntityScope.make
    // The types stay where they were.
    expect<Runtime.RuntimeServices>().type.not.toBe<never>()
    expect<typeof Runtime.make>().type.not.toBe<never>()
  })

  it("keeps the values that have no twin", () => {
    expect(Runtime.eventWindow).type.toBe<number>()
    expect(Entity.isHandle).type.not.toBe<never>()
    expect(Schedule.isSystemStep).type.not.toBe<never>()
    expect(EntityScope.keyOf("Game/Level")).type.toBe<symbol>()
    expect(Query.missingEntityError(1)).type.toBe<Query.Query.MissingEntityError>()
    expect(Command.makeCommands).type.not.toBe<never>()
  })
})
