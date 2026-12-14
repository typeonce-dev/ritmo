import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"

const Score = Descriptor.TransientResource<number>()("Break/Score")
const Root = Schema.defineRoot("Break")
const Game = Schema.bind(Schema.fragment({ resources: { Score } }), Root)
const Step = Game.System("Break/Step", {}, () => {})
const simulate = Game.Schedule(Step)
const runtime = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Score: 0 } }).value

// ---case plain debug: { hostClock } requires Debug.enable({ hostClock })---
Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.test() } })

// ---case checkpoints option is removed from Game.Runtime.make---
Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 16 })

// ---case runtime.snapshot() is replaced by Snapshot.save(runtime)---
runtime.snapshot()

// ---case runtime.restore(data) is replaced by Snapshot.restore(runtime, data)---
runtime.restore({})

// ---case runtime.checksum() is replaced by Snapshot.checksum(runtime)---
runtime.checksum()

// ---case runtime.checkpoint(schedule) is replaced by Checkpoint.make(runtime).take(schedule)---
runtime.checkpoint(simulate)

// ---case runtime.rewind(mark) is replaced by Checkpoint.make(runtime).rewind(mark)---
runtime.rewind(undefined as never)
