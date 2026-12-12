/**
 * Checkpoint values and what the runtime keeps behind them.
 *
 * A checkpoint is an opaque class instance whose payload lives in a private
 * field (`#internal`): it has no own enumerable keys (`Object.keys(cp)` is
 * `[]`, `JSON.stringify(cp)` is `"{}"`), cannot be forged or edited from
 * outside this module, and avoids `WeakMap` + `Object.freeze` overhead on
 * per-frame rollback checkpoints.
 */
class CheckpointHandle {
  #internal: unknown
  constructor(internal: unknown) {
    this.#internal = internal
  }
  static bind(handle: object, internal: unknown): void {
    ;(handle as CheckpointHandle).#internal = internal
  }
  static internalOf(value: unknown): unknown {
    return value instanceof CheckpointHandle ? value.#internal : undefined
  }
  static isCheckpoint(value: unknown): boolean {
    return value instanceof CheckpointHandle
  }
}

/** A new opaque value. Bind it before returning it to the caller. */
export const make = (internal?: unknown): object => new CheckpointHandle(internal)

/** Replace the association on release so retaining a handle cannot pin its payload. */
export const bind = CheckpointHandle.bind

/** What a checkpoint value stands for, or `undefined` when `value` is not one. */
export const internalOf = CheckpointHandle.internalOf

/** Whether `value` is a checkpoint some runtime took. */
export const isCheckpoint = CheckpointHandle.isCheckpoint
