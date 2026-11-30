import { Descriptor, Schema } from "@typeonce/ritmo"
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

const Player = Descriptor.Tag("Game/Player")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Player } }), Root)

// ---case Runtime.make with the schema---
Runtime.make({ schema: Game.schema, services: Game.Runtime.services() })

// ---case Runtime.services---
Runtime.services()

// ---case Schedule.make with the schema---
Schedule.make(Game.schema, [])

// ---case System.System with the schema---
System.System("Game/Tick", { schema: Game.schema }, () => {})

// ---case System access helper---
System.thisTick

// ---case Command.spawns---
Command.spawns(Player)

// ---case Query.read---
Query.read(Player)

// ---case Relation.read---
Relation.read

// ---case Machine.inState---
Machine.inState

// ---case Condition.check with the schema---
Condition.check

// ---case Inspector.make---
Inspector.make

// ---case EntityScope.make---
EntityScope.make("Game/Level", [])

// ---case Entity.handle---
Entity.handle
