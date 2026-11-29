---
"@typeonce/ritmo-netcode": minor
"@typeonce/ritmo": patch
"@typeonce/ritmo-browser": patch
"@typeonce/ritmo-devtools": patch
---

Breaking changes in `@typeonce/ritmo-netcode` so a networked session owns its runtime and eliminates runtime throws:

- **`Netcode.rollback`, `Netcode.lockstep`, and `Netcode.syncTest` now take a runtime factory `(source) => Runtime | Result<Runtime, MakeError>` instead of a pre-built `runtime`, and `Netcode.Seats` no longer exposes `.source`.** Fix: pass `(source) => Game.Runtime.make({ services: Game.Runtime.services(Game.Runtime.service(Seats, source), ...), ... })` directly as the first argument (a failed `Result` from `makeRuntime` returns `Result.failure({ _tag: "RuntimeFailed", error })`), and use `session.render(draw)`, `session.inspect(inspector)`, `session.snapshot()`, `session.checksum()`, and `session.events(Event)` on the returned session (`checkpoint`, `rewind`, `send`, `restore`, and raw `runtime.events` are no longer reachable). Host schedules and inspectors passed to `session.render` / `session.inspect` fail to compile if they read world events (`Game.System.readEvent`); read events via `session.events(...)` instead.
- **Session protocol bumped to version 8 with match-start option agreement (`OptionsMismatch`).** Peers now exchange `inputDelay` / `adaptiveDelay.max`, `hidden.afterMS`, and `hidden.policy` in `hello` and `sync` messages; peers that disagree end the session with `{ _tag: "OptionsMismatch", option, seat, mine, theirs }` instead of silently desyncing or timing out asymmetrically. Fix: ensure every peer passes matching values for `inputDelay` / `adaptiveDelay.max`, `hidden.afterMS`, and `hidden.policy`, and handle `"OptionsMismatch"` in `Netcode.Ended`.
- **`HiddenOptions.then` renamed to `HiddenOptions.policy`, and `hidden` is now required (`HiddenOptions | "none"`).** Fix: rename `then` to `policy` (avoiding `unicorn/no-thenable` lint disables) and pass `hidden: { visibility: BrowserVisibility.make(document), afterMS, policy }` in browsers or `hidden: "none"` in headless tests and bots.
- **`session.drop(seat)` rejects negative/non-whole literals at compile time and returns `Result<void, InvalidSeat>` instead of throwing.** Fix: check `result.ok` (or handle `InvalidSeat`).
- **`session.advance` and `syncTest.advance` return `Result.failure({ _tag: "InvalidLocalInput", reason })` instead of throwing when local input fails schema validation.** Fix: handle `"InvalidLocalInput"` in `SessionError` / `SyncTestError` (and `FixedLoop`'s `onFailure`).
- **`WebSocketNetworkLink.shared(socket).channel.send(text)` rejects literal `"\u0001..."` strings at compile time and returns `Result<void, ReservedPrefix>` instead of throwing.** Fix: check `result.ok` when sending dynamic strings.
