/**
 * Compiling, cast-free rewrites of the real-game workarounds eliminated by this
 * branch (33 of the 86 workarounds found across the 16 games):
 *
 * 1. Snapshot.resource + Snapshot.components (23 hits in inkline-town & dungeon-paint)
 * 2. PixiNodeRegistry.make contextual inference without <Sprite>/<Graphics> (5 hits in dungeon-paint)
 * 3. Clock.hzRaw for dynamic replay/session rates (2 hits in rim-rider & tabletop-grand-prix)
 * 4. Gamepad.isButtonName type guard (1 hit in tabletop-champions)
 * 5. Replay.session preserving the caller's exact runtime type (2 hits in tabletop-champions)
 */
import { Clock, Descriptor, HostClock, Schema, Snapshot } from "@typeonce/ritmo"
import { Gamepad, type InputCapture } from "@typeonce/ritmo-browser"
import { Replay } from "@typeonce/ritmo-devtools"
// oxlint-disable-next-line ritmo/keep-simulation-headless -- host/render fixture exercising PixiNodeRegistry contextual inference
import { PixiNodeRegistry } from "@typeonce/ritmo-pixi"
// oxlint-disable-next-line ritmo/keep-simulation-headless -- host/render fixture exercising NodeRegistry service descriptor
import type { NodeRegistry } from "@typeonce/ritmo-render"
// oxlint-disable-next-line ritmo/keep-simulation-headless -- host/render fixture exercising pixi.js container types
import type { Container, Graphics, Sprite } from "pixi.js"
import { z } from "zod"

// 1. Snapshot.resource & Snapshot.components (replaces `snapshot.resources[...]` casts and `world: any` helpers)
const Fighter = Descriptor.ConstructedComponent(z.object({ slot: z.number(), hp: z.number() }))("Rewrite/Fighter")
const Charter = Descriptor.ConstructedResource(z.object({ seed: z.number() }))("Rewrite/Charter")
const Root = Schema.defineRoot("Rewrite")
const Game = Schema.bind(Schema.fragment({ components: { Fighter }, resources: { Charter } }), Root)

export const readSeedFromSnapshot = (snap: Snapshot.WorldSnapshot): number | undefined => {
  const decoded = Snapshot.resource(snap, Charter)
  return decoded.ok ? decoded.value?.seed : undefined
}

export const findFighterInSnapshot = (snap: Snapshot.WorldSnapshot, slot: number): { readonly id: number; readonly hp: number } | undefined => {
  const decoded = Snapshot.components(snap, Fighter)
  if (!decoded.ok) return undefined
  const hit = decoded.value.find((entry) => entry.value.slot === slot)
  return hit === undefined ? undefined : { id: hit.id, hp: hit.value.hp }
}

// 2. PixiNodeRegistry.make without explicit <Sprite> / <Graphics> generics
const BrickNodes = Descriptor.Service<NodeRegistry.NodeRegistry<Sprite>>()("Rewrite/BrickNodes")
const FlameNodes = Descriptor.Service<NodeRegistry.NodeRegistry<Graphics>>()("Rewrite/FlameNodes")

export const providePixiRegistries = (bricks: Container, flames: Container) =>
  Game.Runtime.services(
    Game.Runtime.service(BrickNodes, PixiNodeRegistry.make(bricks)),
    Game.Runtime.service(FlameNodes, PixiNodeRegistry.make(flames))
  )

// 3. Clock.hzRaw replaces `Clock.hz(session.hz as 120)`
export const stepFromSession = (dynamicHz: number) => Clock.hzRaw(dynamicHz)

// 4. Gamepad.isButtonName replaces `(Gamepad.buttonNames as ReadonlyArray<string>).includes(key)`
export const parsePadButton = (key: unknown): Gamepad.Button | undefined =>
  Gamepad.isButtonName(key) ? key : undefined

// 5. Replay.session preserves the runtime's concrete type on `session.runtime` (no `runtime as ReturnType<...>` cast)
const Controls = Descriptor.Service<InputCapture.Source<number>>()("Rewrite/Controls")
const Tick = Game.System("Rewrite/Tick", { services: { controls: Game.System.consumeService(Controls) } }, ({ services }) => {
  void services.controls.snapshot()
})
const update = Game.Schedule(Tick)
const InspectSeed = Game.Inspector("Rewrite/InspectSeed", { resources: { charter: Game.System.readResource(Charter) } }, ({ resources }) => resources.charter.get().seed)

export const inspectReplayedSeed = (recording: Replay.ReplayFile): number | undefined => {
  const made = Replay.session((playback) => {
    const hostClock = HostClock.test()
    const rt = Game.Runtime.make({
      services: Game.Runtime.services(Game.Runtime.service(Controls, playback.source(Controls))),
      resources: { Charter: { seed: 42 } },
      debug: { hostClock }
    })
    if (!rt.ok) throw new Error("failed")
    return { runtime: rt.value, schedules: { update }, hostClock }
  }, recording)
  if (!made.ok) return undefined
  return made.value.runtime.inspect(InspectSeed)
}
