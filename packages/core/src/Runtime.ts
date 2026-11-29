/**
 * Runtime creation, world storage, and schedule execution.
 *
 * The runtime is the concrete owner of the ECS world. It holds entities,
 * resources, relation graphs, machines, event buffers, lifecycle
 * buffers, and the host-provided services declared by systems.
 *
 * This module is where the library's explicit execution model becomes real:
 *
 * - systems never run without a runtime
 * - schedules are the only way world visibility advances
 * - service injection stays separate from world storage
 * - construction-time validation remains visible through result-returning APIs
 *
 * Reach for this module when wiring the final game object that a browser loop,
 * server process, test, or custom engine adapter will actually execute.
 *
 * @example
 * ```ts
 * declare const audioHost: { play: (sound: string) => void }
 * // ---cut---
 * // Provide the host capabilities systems declared as services. Simulation
 * // time comes from `Clock` and randomness from the `Random` resource,
 * // never from a service.
 * const services = Game.Runtime.services(
 *   Game.Runtime.service(Audio, { play: (sound) => audioHost.play(sound) }),
 *   Game.Runtime.service(Logger, { log: (message) => console.log(message) })
 * )
 *
 * // make always returns a Result. Score is a constructed resource, so
 * // validating it can fail and the Result must be checked.
 * const runtime = Game.Runtime.make({
 *   services,
 *   resources: { Time: Clock.start(step), Score: 0 },
 *   machines: Game.Runtime.machines(
 *     Game.Runtime.machine(GameFlow, { _tag: "Menu" })
 *   )
 * })
 *
 * if (!runtime.ok) {
 *   throw new Error("Invalid runtime bootstrap data")
 * }
 *
 * // The runtime owns the world and executes explicit schedules.
 * runtime.value.tick(setup)
 * runtime.value.tick(update)
 * ```
 *
 * @module Runtime
 * @docGroup runtime
 *
 * @groupDescription Interfaces
 * Public runtime and runtime-view contracts that expose explicit execution boundaries.
 *
 * @groupDescription Type Aliases
 * Shared runtime initialization, service, machine, and validation helper types.
 *
 * @groupDescription Functions
 * The runtime's limits (`eventWindow`, `streamCapacity`). A game makes its
 * runtime, services, and machines with `Game.Runtime`.
 */
export type * from "./internal/modules/Runtime.ts"
export { eventWindow, streamCapacity } from "./internal/modules/Runtime.ts"
