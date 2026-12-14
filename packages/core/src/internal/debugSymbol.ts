import type { HostClock } from "../HostClock.ts"

/** Internal symbol carrying the debug attachment factory on `Debug.Enabled`. */
export const attachDebugSymbol: unique symbol = /*#__PURE__*/ Symbol.for("ritmo/debug/attach") as never

/** Internal shape of the capability returned by `Debug.enable(...)`. */
export interface DebugCapability {
  readonly [attachDebugSymbol]: (host: any) => any
  readonly hostClock: HostClock
}
