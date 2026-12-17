# @typeonce/ritmo-netcode

## 0.30.0

### Minor Changes

- b39d680: `Netcode.rollback` and `Netcode.syncTest` now create their own `Checkpoint.make(runtime, { window })` controller sized to `maxRollback` / `rewind`, and call `Snapshot.save`, `Snapshot.restore`, and `Snapshot.checksum` directly. Games no longer configure `checkpoints` on `Game.Runtime.make`.

### Patch Changes

- 8a7704e: Use `Inspector.run(runtime, ...)` internally in `Session` and `SyncTest` to match `@typeonce/ritmo`'s standalone `Inspector` module.
- 409f36f: Migrate internal query iteration to `@typeonce/ritmo`'s chunked SoA columnar batch API and hoist steady-state `RenderSync` iteration for lower frame time and allocations.
  
  When upgrading games that use `Invariant.fromInspector`, `Session.make({ labels })`, or `RenderSync.system` alongside `@typeonce/ritmo`, update your game-side inspectors and components for the columnar batch API:
  
  - **`queries.x.data` and `each()` in inspectors / invariants** (or use `queries.x.rows()` for detached plain `{ id, values }` entries):
  
    ```diff
    - const health = queries.player.each().map((entity) => queries.player.data.health.get(entity))
    + const bad: Array<number> = []
    + for (const { count, health } of queries.player.each()) {
    +   for (let i = 0; i < count; i++) if (health[i]! < 0) bad.push(health[i]!)
    + }
    ```
  
  - **`entity.id` / `match.id` in label inspectors** (`entities[i]!` and `match` are the entity id itself):
  
    ```diff
    - new Map(queries.players.each().map((entity) => [entity.id, "player"] as const))
    + new Map(queries.players.rows().map((row) => [row.id, "player"] as const))
    ```
  
  - **Optional component columns and presence checks (`data.x.has(match)`):** an optional component column is `undefined` for the whole batch when absent (`if (batch.burning !== undefined)`); on a resolved match from `get`/`single`, use `queries.x.read(match, "burning") !== undefined`.
  
  - **`each().length` in invariants and inspectors** now counts batches (one per set of components, split every 4096 entities):
  
    ```diff
    - const total = queries.buildings.each().length
    + const total = queries.buildings.count()
    ```
  
  - **Plain number ids** stored in game data need `Entity.isHandle(Root)` before passing them to `queries.x.get(handle)` (or `Game.Entity.id(handle)` for `lookup.*` / `commands.*`).
  
  - **Numeric transient components** (such as animation frame counters in `RenderSync`) pass `0`:
  
    ```diff
    - const Frame = Descriptor.TransientComponent<number>()("Game/Frame")
    + const Frame = Descriptor.TransientComponent(0)("Game/Frame")
    ```
- Updated dependencies [b39d680]
- Updated dependencies [8a7704e]
- Updated dependencies [723d24a]
- Updated dependencies [409f36f]
- Updated dependencies [be80b05]
- Updated dependencies [e37bb90]
- Updated dependencies [76772a5]
- Updated dependencies [409f36f]
- Updated dependencies [afa6ce2]
- Updated dependencies [e0bbee9]
- Updated dependencies [6d8874e]
- Updated dependencies [4397842]
- Updated dependencies [2ff6778]
- Updated dependencies [cc178f3]
- Updated dependencies [5e42d50]
  - @typeonce/ritmo@0.30.0

## 0.29.0

### Patch Changes

- Updated dependencies [191f14d]
  - @typeonce/ritmo@0.29.0

## 0.28.0

### Minor Changes

- 79e402e: **`session.leave()`: a seat leaves the match on purpose.** A page that quit a match (back to the lobby, on a socket the lobby keeps) had no way to end its session: the others stalled behind its seat until `timeoutMS`, or until the room called `drop` on their side, and the session stayed subscribed to its `hidden` visibility. Now:
  
  ```ts
  loop.stop()
  session.leave()
  ```
  
  - The session tells the other peers at once (its last inputs, then that it leaves, a few times against loss) and ends: every later `advance` fails with `Disconnected` (`who: "self"`, `reason: "left"`), a `FixedLoop` driven by `update` stops, and it unsubscribes from the visibility. It closes no link. A second call does nothing.
  - The others count the seat out about one round trip later, as after a `drop`, with the new `LeftReason` `"left"` in `status().left`, and play on; when the host leaves, the next seat hosts. A peer that missed the message hears it from the others. The last other seat in the match ends with `Disconnected` (`who: "others"`, `reason: "left"`).
  - Before the match starts it ends the session too, and seat 0 forgets its hello: the match waits for a new session of that seat.
  
  **Breaking: every page of a match must run this version.** The session protocol changed (version 8): a peer on an older release ends with `ProtocolMismatch`. `LeftReason` (and `Disconnected["reason"]`) gained `"left"`: a `switch` over it that must be exhaustive gets a case for it, for example `case "left": return "left the race"`.
  
  `Fuzz.run` with `network.leave` in `@typeonce/ritmo-devtools` now makes about half the seats it draws quit with `session.leave()`, and the others close their link as before; `Found.left` names how each left (`how: "leave" | "close"`).
- 5a0c4d3: Breaking changes in `@typeonce/ritmo-netcode` so a networked session owns its runtime and eliminates runtime throws:
  
  - **`Netcode.rollback`, `Netcode.lockstep`, and `Netcode.syncTest` now take a runtime factory `(source) => Runtime | Result<Runtime, MakeError>` instead of a pre-built `runtime`, and `Netcode.Seats` no longer exposes `.source`.** Fix: pass `(source) => Game.Runtime.make({ services: Game.Runtime.services(Game.Runtime.service(Seats, source), ...), ... })` directly as the first argument (a failed `Result` from `makeRuntime` returns `Result.failure({ _tag: "RuntimeFailed", error })`), and use `session.render(draw)`, `session.inspect(inspector)`, `session.snapshot()`, `session.checksum()`, and `session.events(Event)` on the returned session (`checkpoint`, `rewind`, `send`, `restore`, and raw `runtime.events` are no longer reachable). Host schedules and inspectors passed to `session.render` / `session.inspect` fail to compile if they read world events (`Game.System.readEvent`); read events via `session.events(...)` instead.
  - **Session protocol bumped to version 8 with match-start option agreement (`OptionsMismatch`).** Peers now exchange `inputDelay` / `adaptiveDelay.max`, `hidden.afterMS`, and `hidden.policy` in `hello` and `sync` messages; peers that disagree end the session with `{ _tag: "OptionsMismatch", option, seat, mine, theirs }` instead of silently desyncing or timing out asymmetrically. Fix: ensure every peer passes matching values for `inputDelay` / `adaptiveDelay.max`, `hidden.afterMS`, and `hidden.policy`, and handle `"OptionsMismatch"` in `Netcode.Ended`.
  - **`HiddenOptions.then` renamed to `HiddenOptions.policy`, and `hidden` is now required (`HiddenOptions | "none"`).** Fix: rename `then` to `policy` (avoiding `unicorn/no-thenable` lint disables) and pass `hidden: { visibility: BrowserVisibility.make(document), afterMS, policy }` in browsers or `hidden: "none"` in headless tests and bots. A session made without it does not compile, and the first line of the error prints the expected `hidden` as this fix.
  - **`session.drop(seat)` rejects negative/non-whole literals at compile time and returns `Result<void, InvalidSeat>` instead of throwing.** Fix: check `result.ok` (or handle `InvalidSeat`).
  - **`session.advance` and `syncTest.advance` return `Result.failure({ _tag: "InvalidLocalInput", reason })` instead of throwing when local input fails schema validation.** Fix: handle `"InvalidLocalInput"` in `SessionError` / `SyncTestError` (and `FixedLoop`'s `onFailure`).
  - **`WebSocketNetworkLink.shared(socket).channel.send(text)` rejects literal `"\u0001..."` strings at compile time and returns `Result<void, ReservedPrefix>` instead of throwing.** Fix: check `result.ok` when sending dynamic strings.
- daaa155: **`session.events(...)` hands out the runtime's `EventRecord`.** The record shape and the window moved to core, where `runtime.events(...)` uses them too, so a host reads both readers' events with one type. `Netcode.EventsLost` is `Runtime.EventsLost` with the session's reasons (`"unread" | "resync" | "save"`), unchanged in shape. The netcode docs say to read events only through the session: the runtime's own reader would report every rollback as a `"rewind"`.
  
  **Breaking (names only):** `Netcode.EventRecord` and `Netcode.eventWindow` are gone; use the core ones (same shape, same value, 1024).
  
  ```diff
  +import * as Runtime from "@typeonce/ritmo/Runtime"
  -const heard: Array<Netcode.EventRecord<Hit>> = []
  +const heard: Array<Runtime.EventRecord<Hit>> = []
  -const kept = Netcode.eventWindow
  +const kept = Runtime.eventWindow
  ```
- 6085350: **`WebSocketNetworkLink.shared(socket)` shares one socket between a match and the game's own messages.** A page usually keeps one WebSocket to its room for the lobby and the match, and `make(socket)` takes every text message on the socket, so a game had to write its own `NetworkLink` to tell them apart. `shared` splits the socket into `link`, for the session, and `channel`, for the game's own texts (`GameChannel`: `send`, `receive`, `status`, polled like a link). Neither sees the other's messages:
  
  ```ts
  const { link, channel } = WebSocketNetworkLink.shared(socket)
  channel.send(JSON.stringify({ ready: true }))
  for (const text of channel.receive()) lobby.show(JSON.parse(text))
  ```
  
  The link frames each session message with a reserved first character, `"\u0001"`, that a JSON text never starts with; `channel.send` rejects literal strings starting with `"\u0001"` at compile time and returns `Result<void, ReservedPrefix>` for dynamic strings. The relay (the game's own server) needs one rule: forward a text for which `WebSocketNetworkLink.isSession(text)` holds to the other peers as it is, and handle the rest itself. The framing is part of the session protocol, so the relay and every page run the same release, as the protocol version already requires. `make(socket)` is unchanged, for a socket that carries the match alone. A game with its own splitting link can replace it with `shared`.

### Patch Changes

- ac949dc: - **Breaking:** a value that `Game.*` also exposes is no longer exported by a core module, from the root or a subpath (`@typeonce/ritmo/Runtime`, `/System`, `/Schedule`, `/Query`, `/Relation`, `/Command`, `/Machine`, `/Condition`, `/Inspector`, `/EntityScope`, `/Entity`). Imported directly they compiled and some did less: `Runtime.make({ schema, services })` tracked no sub-states and registered no scope triggers, so a restore with scopes failed with `UnknownScope`; `Command.spawns(Player)` skipped what `Player` requires; an `EntityScope.make` scope never fired its triggers. Every type stays importable from the same path (`Runtime.Runtime`, `Query.QueryEntity`, `Entity.EntityId`, ...), and so do the values with no twin: `Entity.isHandle`, `EntityScope.keyOf` / `nameOf`, `Query`'s lookup error constructors, `Runtime.eventWindow` / `streamCapacity`, `Schedule.isSystemStep`, `Command.makeCommands`, and every value of `Checkpoint`, `Clock`, `Random`, `Result`, `Snapshot`, `FixedLoop`, `HostClock`, `Ops`, `Descriptor`, `Debug`, `Brand`, `Requirement`, and `Schema`. A public module that exports a `Game.*` twin again fails `packages/core/dtslint/NoGameTwins.tst.ts`. **Fix:** use the bound game's member:
  
    ```text
    before                                                  after
    Runtime.make({ schema: Game.schema, services })         Game.Runtime.make({ services })
    Runtime.service(Logger, logger) / Runtime.services(...) Game.Runtime.service(Logger, logger) / Game.Runtime.services(...)
    Schedule.make(schema, [A, B]) / Schedule.Schedule(A, B) Game.Schedule(A, B)
    Schedule.when(schema, conditions, entries)              Game.Schedule.when(conditions, ...entries)
    System.System(name, { schema, ...spec }, run)           Game.System(name, spec, run)
    System.readResource(R) (and every access helper)        Game.System.readResource(R)
    Command.spawns(Player) / Command.spawn(...)             Game.System.spawns(Player) / Game.Command.spawn(...)
    Query.Query({...}) / Query.read(Position)               Game.Query({...}) / Game.Query.read(Position)
    Relation.read(ChildOf)                                  Game.Query.readRelation(ChildOf)
    Machine.inState(Flow, "Playing")                        Game.Condition.inState(Flow, "Playing")
    Condition.check(schema, name, spec, predicate)          Game.Condition.check(name, spec, predicate)
    Inspector.make(name, { schema, ...spec }, read)         Game.Inspector(name, spec, read)
    EntityScope.make(name, triggers)                        Game.EntityScope(name, { despawnOnExit: [Flow, "Playing"] })
    Entity.handle(entity)                                   Game.Entity.handle(entity)
    ```
  - **`@typeonce/ritmo-netcode`:** the session's event ledger builds its inspector through `Schema.bind` on the runtime's schema instead of the unbound `Inspector.make`.
- 2516865: `Netcode.rollback`, `Netcode.lockstep`, `Netcode.syncTest`, and `Fuzz.run` over a `network` no longer check at compile time that every component and resource has a schema or is transient: `@typeonce/ritmo` no longer has a descriptor that is neither, so every runtime can save and restore.
- Updated dependencies [a9fbb07]
- Updated dependencies [1028e89]
- Updated dependencies [f90a68a]
- Updated dependencies [622a2be]
- Updated dependencies [6ad99bc]
- Updated dependencies [ac949dc]
- Updated dependencies [568ff57]
- Updated dependencies [497364e]
- Updated dependencies [f791874]
- Updated dependencies [3d42a23]
- Updated dependencies [322f61d]
- Updated dependencies [b75a7d6]
- Updated dependencies [72c7da6]
- Updated dependencies [0dd9af9]
- Updated dependencies [84591c9]
  - @typeonce/ritmo@0.28.0

## 0.27.0

### Minor Changes

- e7078d5: **`session.events` confirms the ticks a save makes final.** A save (the match's start, `resync()`, a page seated again after it loaded again, a hidden page back under `"resync-on-return"`) is the host's world as it ran, guesses of other seats' input included. Until now every peer, the host too, withdrew the ticks it had run before the save but not confirmed yet, and never confirmed them: their events were gone without a word. Under rollback that is up to `maxRollback` ticks on every page at each save: a page that reloads mid-match lets the others run on guesses of its seat until it is back, so a lap, a checkpoint, or a sound of that stretch never reached any page. The page the save seated was not affected: it confirms every tick from the save on, as before.
  
  - The host confirms every tick it ran before its save.
  - The save carries the inputs each of its last ticks ran with on the host. Every other peer confirms the ticks it ran with the same inputs, from a tick both confirmed; what `predicted()` handed out of them stands.
  - The ticks before the save that a peer ran otherwise, confirmed otherwise (it had an input the host's world never got), or did not run at all, are reported by `lost()` with the new reason `"save"`, and what was predicted of them is withdrawn. A page the save seats for its first match (one that loaded again) is told nothing of the ticks before it: the save's world holds them.
  - Fixed: a peer ahead of the host can confirm the save's own tick and the `inputDelay` ticks after it; `lost()` reported one tick fewer when a resync ran them again with other events.
  
  The sync message carries the inputs (protocol version 6, with this release's other session changes): every page of a match runs this release.
  
  **Breaking (types only):** `EventsLost["reason"]` is `"unread" | "resync" | "save"`. A `switch` over it adds a case; ticks reported `"save"` are ones whose events this peer cannot tell, like `"resync"`:
  
  ```ts
  const lost = hits.lost()
  if (lost !== undefined && lost.reason !== "unread") {
    // "resync" or "save": the match ran ticks lost.from to lost.to otherwise than this page acted on
  }
  ```
- 7828818: **A session sends one message per link per frame, and lighter ones.** Until now a session handed its links a message for each thing it said (inputs, checksums, pings, pongs), every step, so a frame that ran several steps sent several of each, and a relay that bills per message (a Cloudflare Durable Object) paid for all of them. Now everything one frame says goes out as one message per link, a bundle: driven by `session.update` from a `FixedLoop`, one per host frame however many steps it ran; each `advance` called directly is a frame of its own.
  
  - A bundle names the protocol, the sender, and its epoch once. It still carries every input a peer has not acknowledged (a lost message costs nothing the next one does not repeat), but writes each distinct input once and which of them each tick had: a held input is two numbers however many ticks it was held. Acknowledgements are written as how far behind the sender's tick they are.
  - A message that must survive loss (a seat reported gone, a change of who plays) goes out with the next five frames' bundles instead of five times in one frame. A page that hides still sends its announcement five times at once: no frame follows.
  - `status().sent` counts the messages handed to the links and their bytes in UTF-8.
  
  Over 120 ms with 60 ms of jitter and 5% loss, on pages at 60 Hz that sometimes run two or three steps in a frame: 2 peers went from 139 messages and 62 KiB a second to 97 and 16 to 23 KiB; 8 peers from 728 and 290 KiB to 387 and 73 to 103 KiB (the lower figure for input held 20 frames, the higher for input that changes nearly every frame).
  
  **Breaking: every page of a match must run this version.** The session protocol changed (version 6): a peer on 0.26 or older ends with `ProtocolMismatch`.
  
  **Breaking: the function `session.update(...)` returns takes the loop's two arguments.** Passed to `FixedLoop.start` as it is, nothing changes. Called from the game's own `update`, pass them through, so the session knows the frame's last step:
  
  ```diff
   const tick = session.update({ input: readInput, onHalted })
   FixedLoop.start({
     ...loop,
  -  update: () => tick(),
  +  update: (seconds, at) => tick(seconds, at),
   })
  ```
  
  A link that batched the session's messages itself (an outbox flushed once per task) can send each as it is now.

### Patch Changes

- Updated dependencies [7828818]
  - @typeonce/ritmo@0.27.0

## 0.26.0

### Minor Changes

- 67cf6be: **A match plays on when a seat leaves.** Until now one player closing a tab, losing the connection, or reloading ended the session of every peer with `Disconnected`. Now the peers still playing agree on the seat's last input and go on, with no save and no restart, and a session ends only when it is the last one in the match or out of it.
  
  - A seat is out once it sent nothing for `timeoutMS`, once the link that carried it closed (one link per peer), or once the game tells a session its transport saw the seat go: `session.drop(seat)`, for a relay that sees a socket close long before the timeout. One peer that knows is enough: it tells the others.
  - Every peer reads the same input for that seat from the same tick: `Netcode.seats(codec, { count, idle, left })` takes the input of a seat that left (`idle` when omitted). Give one no player can send and a system can tell a seat without a driver from one that presses nothing: park its car, remove it, hand it to a bot.
  - `session.status().left[seat]` is `undefined`, or `{ reason, lastInput, tick }`, for a HUD.
  - No confirmed tick runs again when a seat leaves, so `session.events(...)` readers lose and repeat nothing.
  - The host is the lowest seat still playing: when seat 0 leaves, the next seat answers `resync()` and makes the saves. Under `hidden`, it is that seat that is never played around.
  - A seat that left gets its seat back with a save: when its session reaches the others again, or when a new session says hello for it (a reloaded page). A reload within `timeoutMS` no longer ends a match of two.
  - The network fuzzer makes seats leave: `Fuzz.run`'s `network.leave` in `@typeonce/ritmo-devtools`.
  
  **Breaking: every page of a match must run this version.** The session protocol changed: a peer on 0.25 or older ends with `ProtocolMismatch`, as after any protocol change.
  
  **Breaking: `Disconnected` no longer means "a seat left".** It ends a session that is the last one in the match, or out of it, and its new `who` says which: `"others"` (everyone else left; `seat` is the last other seat, `reason` why it left) or `"self"` (this session is out; `seat` is its own). `seat` is always a number: a session whose every link closed ends with `who: "self"`, its own seat, and `"closed"`, where `seat` was `undefined`. `reason` is the new `Netcode.LeftReason`, which adds `"dropped"`. This replaces 0.23's `"restarted"` fix ("a seat whose page reloads ends the match"): `"restarted"` with another seat's number no longer reaches `onFailure`, since the new page is given the seat; it now comes with `who: "self"`, when another page took this session's place.
  
  ```diff
   const describe = (failure: Netcode.Disconnected): string => {
  -  switch (failure.reason) {
  -    case "closed": return "the connection closed"
  -    case "timeout": return `seat ${failure.seat} went silent`
  -    case "restarted": return `seat ${failure.seat} reloaded: start a new match`
  -  }
  +  if (failure.who === "others") return "everyone else left"
  +  return failure.reason === "restarted" ? "this game is open in another tab" : "you were disconnected"
   }
  ```
  
  A game of more than two seats that must end when anyone leaves now says so itself: end the match in the simulation when a system reads the `left` input.
  
  A match still starts only once every seat said hello, and nothing times out before that: a seat that never arrives is the lobby's to handle.
  
  **Breaking (types only):** `Netcode.Seats` has `left`, `Netcode.Status` has `left`, and `Netcode.Session` has `drop`. Code that builds one by hand (a test double) adds the field: `left: idle` on seats, `left: [undefined, undefined]` on a status, `drop: () => {}` on a session.

### Patch Changes

- Updated dependencies [67cf6be]
  - @typeonce/ritmo@0.26.0

## 0.25.0

### Patch Changes

- Updated dependencies [ddfca6f]
- Updated dependencies [cd6bb2e]
- Updated dependencies [989049f]
- Updated dependencies [3481d8f]
- Updated dependencies [bec95ec]
  - @typeonce/ritmo@0.25.0

## 0.24.0

### Patch Changes

- Updated dependencies [2bbc1ef]
- Updated dependencies [d2f2543]
  - @typeonce/ritmo@0.24.0

## 0.23.0

### Minor Changes

- c07e93e: `EventsLost` has a `reason`: `"unread"` (the reader fell behind, as before) or `"resync"`. A peer one or two ticks ahead of seat 0 can confirm ticks that seat 0's next save makes idle; when the resync runs them again with other events, `lost()` now reports those ticks with `reason: "resync"`, where before the events it had handed out as confirmed stayed in the host's sound or score with no report. The new run's events are still not handed out a second time, and a tick that runs again with the same events (compared by value) reports nothing. `lost()` returns one report per call, a `"resync"` one first.
  
  Code that builds an `EventsLost` (a test double) adds the field:
  
  ```diff
  -const lost: Netcode.EventsLost = { _tag: "EventsLost", from: 10, to: 12 }
  +const lost: Netcode.EventsLost = { _tag: "EventsLost", from: 10, to: 12, reason: "unread" }
  ```
- c07e93e: **Breaking: the local input goes through the input schema, and one the schema rejects throws.** `advance(local)` (and `syncTest`'s `advance`) now encodes `local`, writes it as JSON, and decodes it with the seats' schema, as every other peer does with the message, and this peer simulates the decoded value. Before, the local peer simulated the raw value and the others its decoded form: a schema that normalizes (a clamp, a default, a strip) desynced the match on the first input it changed, and an input the schema rejects (an analog `dx` of `0.5` where the schema wants a whole number; it compiles as `number`) was dropped by every other peer, so the match stalled for good with no error.
  
  An input the schema rejects now throws from `advance` with `Netcode: the local input does not decode with the input schema: <issues>`, like one that does not encode already did. The fix is to hand `advance` the schema's output type, for example:
  
  ```diff
  -session.advance({ dx: stick.x, fire })
  +session.advance({ dx: Math.round(stick.x), fire })
  ```
  
  `Netcode.seats` checks `idle` the same way, so an `idle` that does not survive JSON fails there with `InvalidOptions`.
- 1b83e0c: **A seat whose page reloads ends the match instead of deadlocking it.** A new session for a seat already in the match restored seat 0's stored save and waited for inputs seat 0 had pruned, while seat 0 ignored the new session's inputs: both stayed `Stalled` with no timeout. Now every peer ends with `Disconnected` and the new reason `"restarted"`, naming the seat, and so does the new session (at once when seat 0's save reaches it, or after `timeoutMS` of hearing a match that runs without it). There is no way back into the match: `onFailure` shows that the match ended and offers a new one. Sessions are told apart by their `hostClock` reading when made, carried in hellos, pings, and saves.
  
  **`status().waiting`** names what a stalled session waits for: `{ seat, tick, forMS }` (the seat whose input for `tick` this peer cannot run past, and for how long by `hostClock`), or `undefined` while it runs, waits for a save, or is halted. A HUD draws "waiting for seat 1"; a headless test says why a match stopped.
  
  Code that matches every `Disconnected` reason, or builds a `Status` (a test double), adds the new member:
  
  ```diff
   switch (failure.reason) {
     case "closed": return "the connection closed"
     case "timeout": return `seat ${failure.seat} went quiet`
  +  case "restarted": return `seat ${failure.seat} reloaded: start a new match`
   }
  -const status: Netcode.Status = { ...fields, delayChanges: 0 }
  +const status: Netcode.Status = { ...fields, delayChanges: 0, waiting: undefined }
  ```
  
  Session bugs over a jittery, lossy link are fixed:
  
  - Inputs of a newer epoch that overtook their save were taken into the old timelines, with the acknowledgements they carry: a peer could prune its own inputs for ticks the save then ran again and stall for good, or desync after the resync. Inputs (and their acknowledgements and pacing) now apply only in the epoch they were sent in; the sender sends them again.
  - A hidden tab announced its hide once, so under loss the others could miss it and end with `Disconnected` after `timeoutMS`. The announcement now carries the inputs the others still need, goes out five times, and every peer that heard it passes it on with its pings while the seat is hidden (with two seats, it is lost only when all five copies are). Its inputs count in a later epoch too, from that save's floor on; one of a newer epoch waits for its save, but the seat counts as hidden at once, so a seat that hides right after a save is not timed out by a peer whose save was lost.
  - A message overtaken by a later one lowered the acknowledgements a peer held, so a seat that hid could announce fewer inputs than the others had already run with: a desync with a long input delay (rollback), and after a resync (lockstep). Acknowledgements now only grow.
  - A seat back from a hide under `"resync-on-return"` sent checksums of the ticks it ran on guesses while it waited for its save, and the others ended `Desynced`. A seat played around sends no checksums.
  
  The session protocol is version 3: a peer on an earlier version ends with `ProtocolMismatch`. Give every peer the same release.

### Patch Changes

- d2970e8: `SyncFailed`'s doc names `QueuedCommands`: a session whose `simulate` leaves a command queued after its last marker ends with it on the first checksum or save, since `runtime.checksum()` and `runtime.snapshot()` now fail then. End `simulate` with `Game.Schedule.applyDeferred()`. Peers that restore a save no longer keep their own transient resources or report the replaced world's despawns (see `@typeonce/ritmo`), which made a match desync after its first save or after every resync. No code changes.
- c07e93e: A session enforces the sender's own limits on what it receives, so another peer cannot grow its memory without bound: an inputs message with more than 64 inputs, or a checksum longer than 16 characters, is malformed, and inputs or checksums for ticks further ahead than an honest peer can be (more than `2 * (maxRollback + inputDelay) + 64` ticks past this peer's last input, `adaptiveDelay.max` for an adaptive delay) are dropped. Both count in `status().dropped`. An honest match whose peers give the same `maxRollback` and delay drops nothing, through a resync and a seat that hides and returns; a peer given a larger `maxRollback` may see some inputs dropped until they are in reach, and sends them again.
- Updated dependencies [5a16a40]
- Updated dependencies [148ec5f]
- Updated dependencies [4df0496]
- Updated dependencies [4df0496]
- Updated dependencies [0dd0a84]
- Updated dependencies [51a0b7f]
- Updated dependencies [dff932a]
- Updated dependencies [dfe3432]
- Updated dependencies [52d6a6f]
- Updated dependencies [02ca2a4]
- Updated dependencies [7e416f5]
- Updated dependencies [40f60e7]
- Updated dependencies [51efba5]
- Updated dependencies [5f9fe33]
- Updated dependencies [1b83e0c]
- Updated dependencies [ca0544d]
- Updated dependencies [4a32ad1]
- Updated dependencies [917001b]
- Updated dependencies [0f4a5fe]
- Updated dependencies [4df0496]
- Updated dependencies [02b8683]
- Updated dependencies [791517f]
- Updated dependencies [4fc0728]
- Updated dependencies [207e611]
- Updated dependencies [d2970e8]
- Updated dependencies [c99b968]
- Updated dependencies [08c0c91]
- Updated dependencies [78683e7]
- Updated dependencies [04d2a9d]
  - @typeonce/ritmo@0.23.0

## 0.22.0

### Patch Changes

- Updated dependencies [82a11f4]
  - @typeonce/ritmo@0.22.0

## 0.21.0

### Minor Changes

- d1d864d: **Breaking: the packages require Node 22 or newer (Node 20 reached end of life on 2026-04-30).** `engines.node` is `>=22` for `@typeonce/ritmo`, `-browser`, `-render`, `-pixi`, `-math`, and `-netcode`; `>=22.12` for `@typeonce/oxlint-plugin-ritmo` (oxlint's own floor); `>=22.15` for `@typeonce/ritmo-devtools` (unchanged); and `>=22.19` for `@typeonce/ritmo-tools` (what `@effect/platform-node` needs). On Node 20, upgrade Node: `nvm install 22` (or 24), or `"node": ">=22"` in your CI's setup step.

### Patch Changes

- Updated dependencies [50597a8]
- Updated dependencies [15e5aa9]
- Updated dependencies [6b7df96]
- Updated dependencies [d1d864d]
- Updated dependencies [f30c9c6]
- Updated dependencies [d989c0b]
- Updated dependencies [027634b]
- Updated dependencies [87466e9]
  - @typeonce/ritmo@0.21.0

## 0.20.0

### Patch Changes

- Updated dependencies [b5f78e7]
- Updated dependencies [7b0dcd2]
- Updated dependencies [b101512]
- Updated dependencies [7853fea]
- Updated dependencies [72f2c40]
  - @typeonce/ritmo@0.20.0

## 0.19.1

### Patch Changes

- @typeonce/ritmo@0.19.1

## 0.19.0

### Patch Changes

- 1a36354: Rollback sessions no longer end with `CheckpointLost` (`Released` for `"window"`) while every wrong guess is within `maxRollback`, when the runtime keeps no more checkpoints than that. A rollback rewinds to the checkpoint of its tick, which the runtime keeps, and the session then took a second checkpoint for the same tick: each rollback spent one slot of the window for nothing, so with several seats correcting guesses inside one window it covered fewer than `maxRollback` ticks (4 seats, `maxRollback: 12`, `checkpoints: 12`: lost at frame 25). The session now reuses the checkpoint it rewound to, as `RollbackOptions.maxRollback` already says: the runtime must keep at least `maxRollback` checkpoints.

  If you drive `runtime.checkpoint` and `runtime.rewind` yourself, do the same: a rewind keeps the checkpoint it went to, so take no new one for that tick when it runs again (the `Checkpoint` module's example shows it).

- Updated dependencies [6e69a51]
- Updated dependencies [612c30a]
- Updated dependencies [832169a]
- Updated dependencies [818ad0b]
- Updated dependencies [1a36354]
  - @typeonce/ritmo@0.19.0

## 0.18.0

### Patch Changes

- Updated dependencies [8322cd7]
  - @typeonce/ritmo@0.18.0

## 0.17.0

### Patch Changes

- 9346953: The `@typeonce/oxlint-plugin-ritmo` README lists built-in oxlint rules that pair well with Ritmo, each with the Ritmo mistake it catches: a `Result` checked with `if` instead of `.ok`, a switch over a closed set that misses a new member, an asset load or upload that is never awaited, `[object Object]` in HUD text, and oxlint's default `correctness` rules. The type-aware ones need `oxlint-tsgolint` and `oxlint --type-aware`.

  The packages' sources pass these rules: unnecessary type assertions and default type arguments are gone, unused imports are removed, and switches over closed sets name every member. The published types are the same types, written without their default arguments.

- Updated dependencies [15c55ac]
- Updated dependencies [39aeaf4]
- Updated dependencies [9346953]
- Updated dependencies [db0804a]
- Updated dependencies [3d1f862]
  - @typeonce/ritmo@0.17.0

## 0.16.1

### Patch Changes

- @typeonce/ritmo@0.16.1

## 0.16.0

### Patch Changes

- 9b0379e: **Every JSDoc `@example` now compiles against the current API.** Examples are type-checked in CI as a game would import them, so they no longer cite exports that do not exist or call them with the wrong arguments. What changed in meaning:

  - `Game.Runtime.make(...)` with a constructed resource (a `Clock.resource`, a `Descriptor.ConstructedResource`) returns a `Result` that may fail: the examples check `ok` instead of reading `.value`.
  - A captured input resource is typed from its source: `Descriptor.TransientResource<InputCapture.SnapshotOf<typeof KeyboardInput>>()`, not `Keyboard.Snapshot<...>`.
  - `Netcode.seats(...)` returns a `Result`: check it instead of `.value!`.
  - `Lint.Target<typeof Game.schema, typeof Root>` takes the schema root second.
  - `NodeRegistry.make` infers the node type from `attach`'s parameter, with no explicit generic.

- 9290521: `session.advance(...)` counts the ticks a rollback ran again in its result. The rollback made at the start of an advance was left out of `again` (and `ticks`), so a game reading the result saw `again: 0` while `status().again` grew.
- Updated dependencies [9b0379e]
- Updated dependencies [be9af72]
- Updated dependencies [9b0379e]
- Updated dependencies [9290521]
- Updated dependencies [9290521]
- Updated dependencies [1b55d21]
  - @typeonce/ritmo@0.16.0

## 0.15.0

### Minor Changes

- c75daff: **Breaking: `Ops` and `Random` moved from `@typeonce/ritmo-math` into `@typeonce/ritmo`.** Determinism belongs to the runtime: every simulation needs same-bits math and a seeded generator, with or without the 2D helpers. The modules are unchanged; only the import path moves, and `@typeonce/ritmo-math` no longer exports them. The `Ops` header now states that its list is closed: the 22 functions engines may approximate and `**`; everything else on `Math` is already exact. `@typeonce/ritmo-devtools` and `@typeonce/ritmo-netcode` no longer depend on `@typeonce/ritmo-math`.

  ```diff
  - import { Ops, Random } from "@typeonce/ritmo-math"
  + import { Ops, Random } from "@typeonce/ritmo"
  - import * as Random from "@typeonce/ritmo-math/Random"
  + import * as Random from "@typeonce/ritmo/Random"
  - import * as Ops from "@typeonce/ritmo-math/Ops"
  + import * as Ops from "@typeonce/ritmo/Ops"
  ```

  `oxlint --fix` with `ritmo/use-ops-for-math` adds the new import where a `Math` call is rewritten; other imports need the path changed by hand.

- b77b17d: **A library that keeps its own world (Rapier, Box2D) can run inside a rewound schedule: `Checkpoint.rewindable`.** `runtime.checkpoint(simulate)` refused any service that is not a `snapshot()` source or plain data, since a rewind would call it again for every tick run again. A rewindable service gives a typed `save` and `restore`: every checkpoint keeps its `save` output (freed when the checkpoint is released), and `runtime.rewind` restores it and makes the result `current`.

  ```ts
  const physics = Checkpoint.rewindable(world, {
    save: (world) => world.takeSnapshot(),
    restore: (bytes) => {
      const restored = RAPIER.World.restoreSnapshot(bytes);
      return restored === undefined
        ? Result.failure({ _tag: "CorruptSnapshot" as const })
        : Result.success(restored);
    },
  });
  const Physics = Descriptor.Service<typeof physics>()("Game/Physics");
  // Systems read `services.physics.current` each run; `runtime.checkpoint(simulate)` compiles.
  ```

  - Cost: one `save` per checkpoint for each rewindable service the runtime was given, one `restore` per rewind. A runtime without one pays nothing.
  - A failing `restore` fails the rewind with the new `RewindError` member `RestoreFailed { service, error }`, changing nothing. `runtime.rewind` types it by each service's name and `restore` error; a runtime without rewindable services never returns it. `RewindError` takes the failures as a parameter (`RewindError<never>` for none); bare `RewindError` covers every runtime. Netcode reports it as `CheckpointLost`.
  - Not in saves or checksums: `runtime.snapshot()` does not include a rewindable service, `runtime.restore(save)` (and a netcode resync) leaves it as it is, and `runtime.checksum()` does not cover it. Mirror what gameplay reads from the library into components.

  **Breaking (types only):** bare `Checkpoint.RewindError` (and so `Netcode.CheckpointLost["error"]`) now includes `RestoreFailed`. An exhaustive `switch` on its `_tag` adds the case; one over `runtime.rewind(...)`'s own result needs nothing for a runtime without rewindable services:

  ```diff
    switch (error._tag) {
      case "OtherRuntime": ...
      case "Released": ...
  +   case "RestoreFailed": console.error(error.service, error.error); break
    }
  ```

- 637fa1f: **Adaptive input delay.** `inputDelay` is a fixed number of ticks, and the right value depends on a connection that changes during a match. Give `adaptiveDelay` instead and the session moves the delay within the bounds from the measured round trip:

  ```ts
  Netcode.rollback(runtime, { ...options, adaptiveDelay: { min: 1, max: 4 } });
  session.status().inputDelay; // the delay in use
  ```

  - The delay starts at `max` and moves to `ceil(roundTripMS / 2 / step ms)` for the slowest other seat (the smoothed round trip), clamped to the bounds, once that target held for 4 measurements in a row (one every 250 ms).
  - Each seat moves only its own delay. Every input message already names its tick, so a change needs no agreement and no protocol change; seats may run different delays. A rise leaves the ticks it skips idle (`seats.idle`); a fall drops the local input for as many frames (`Advanced.input` is `undefined`), so no tick gets two inputs.
  - Every peer must give the same `inputDelay`, or the same `adaptiveDelay.max`: after a save, that many ticks are idle for every seat.
  - Giving both `inputDelay` and `adaptiveDelay` does not compile (`give inputDelay or adaptiveDelay, not both`). Bounds that are not whole numbers with `0 <= min <= max` fail with `InvalidOptions` (`field: "adaptiveDelay"`).
  - `Status` gains `inputDelay` (the delay in use) and `delayChanges` (how many times it moved).
  - `MemoryNetworkLink` links gain `setLatency(ms)`, to change a peer's latency mid-match in tests.
  - The netcode playbook recommends `adaptiveDelay` for play over the internet.
  - **Breaking: `inputDelay` moved from `Netcode.Options` to the new `Netcode.Delay`.** Options passed inline to `rollback` and `lockstep` are unchanged. Where options are typed by hand, add the delay type:

    ```diff
    - const options: Netcode.Options<PlayerInput> = { seats, seat, links, hostClock, step, inputDelay: 3 }
    + const options: Netcode.Options<PlayerInput> & Netcode.Delay = { seats, seat, links, hostClock, step, inputDelay: 3 }
    ```

- 44e9b42: **Effects under rollback: `session.events(Event)` hands host code the simulation's events as confirmed, predicted, and withdrawn streams.** A rolled-back tick runs again and publishes its events again, so a sound played from an event played once per run, and every game de-duplicated events by confirmed tick by hand. A session now owns that: each `session.events(descriptor)` call is one host reader, pulled after the session advanced.

  ```ts
  const hits = session.events(Hit); // an event of the runtime's schema
  for (const { tick } of hits.withdrawn()) particles.cancel(tick); // a rollback undid this tick's hits
  for (const { tick, value } of hits.predicted())
    particles.burst(tick, value.at); // may still be undone
  for (const { value } of hits.confirmed()) sounds.play(value.kind); // exactly once per hit
  const lost = hits.lost(); // EventsLost when the reader fell more than Netcode.eventWindow ticks behind
  ```

  - `confirmed()` hands out each event once, when its tick can no longer run again (a lockstep session confirms every tick it runs). `predicted()` hands out events of ticks that may still be rolled back, stamped with the tick. A tick a rollback runs again keeps what was handed out when its events are the same (plain data, compared by value); otherwise `withdrawn()` names it and its new events are predicted again. A resync withdraws every predicted tick.
  - An event outside the runtime's schema does not compile. `Netcode.Session` takes the schema's events as a third type parameter (`never` by default): a session annotated as `Netcode.Session<Input, TickError>` reads none. Annotate it with the events to read, `Netcode.Session<Input, TickError, typeof Hit>`, or let `Netcode.rollback(...)` infer it.
  - New exports: `EventStreams`, `EventRecord`, `Withdrawn`, `EventsLost`, `eventWindow`.
  - Replaces acting on events once `status().confirmed` passed their tick: the `Checkpoint` docs and the netcode playbook now point to `session.events(...)`.

- 6b0d73e: **Hidden tabs announce themselves instead of timing out.** A browser stops a hidden tab's frames, so its peer went silent and the match ended with `Disconnected { reason: "timeout" }`. Sessions take an optional `hidden` option: the session hears the moment its page hides, tells the others, and they apply the declared policy and show it in the new `status().hidden` (one boolean per seat):

  ```ts
  import { BrowserVisibility } from "@typeonce/ritmo-browser";

  const session = Netcode.rollback(runtime, {
    ...options,
    hidden: {
      visibility: BrowserVisibility.make(document),
      afterMS: 30_000,
      then: "resync-on-return",
    },
  });
  // HUD: session.status().hidden[seat] → "waiting for Ada"
  ```

  - `"stall"`: the others wait for the hidden seat; it goes on from where it stopped when it returns.
  - `"resync-on-return"`: the others play on with idle input for it; on return, seat 0 sends a save and it restores it (its `advance` is `Waiting` meanwhile). While seat 0 itself is hidden, the others wait.
  - A hidden seat that never returns still ends the session with `Disconnected`, at most `afterMS + timeoutMS` after it hid.

  New in netcode: `Visibility` (the contract), `MemoryVisibility` (a page a test hides and shows), `Netcode.HiddenPolicy`, `Netcode.HiddenOptions`. New in browser: `BrowserVisibility.make(document)` over the Page Visibility API.

  **Breaking:** the session protocol is now version 2, so peers on an older version end with `ProtocolMismatch`. Fix: update every peer to the same release.

- 7722666: **`Netcode.syncTest` proves a rollback game rewinds exactly, on one peer with no network.** Each `advance(local)` runs the next tick with seat 0's input (every other seat gets `predict` of its previous one), then forces a rollback of `rewind` ticks and runs them again, comparing the world's checksum at the start of every tick with the first run's. State a rewind cannot put back (a module variable, a service with its own memory) fails with the new `RewindDiffers` error at the first tick whose world differs, carrying both checksums and, with `keepSnapshots: true`, both saves for `Desync.compare` (`@typeonce/ritmo-devtools`). It takes `rollback`'s types, so a schedule that cannot be rewound or a runtime that cannot save does not compile, and a `rewind` deeper than the runtime's checkpoints fails at construction. `status()` counts the forced rollbacks. Run it in the game's tests before shipping:

  ```ts
  const test = Netcode.syncTest(runtime, { simulate, seats, rewind: 8 });
  if (test.ok)
    for (const local of script) expect(test.value.advance(local).ok).toBe(true);
  ```

### Patch Changes

- d01a735: **Zod schemas work with Ritmo: the schema back to the saved form is under `"~encode"`, not `encode`.** Zod (from 4.1) gives every schema an `encode()` method, which Ritmo read as its encode schema: `Descriptor.ConstructedComponent(z.object(...))` did not compile, and with a cast `runtime.snapshot()` threw `Cannot read properties of undefined (reading 'validate')`. The key now starts with `~`, like Standard Schema's own `~standard`, so no library's methods collide with it. A Zod, Valibot, or ArkType schema of plain data passes as it is; Ritmo's tests now save and load a schema of each, and of Effect, through JSON.

  - **Breaking: a codec carries its encode schema as `"~encode"`.** The Effect helper from the skill's `references/effect.md` (or a hand-written codec) renames the key:

    ```diff
     return {
       "~standard": Schema.toStandardSchemaV1(json)["~standard"],
    -  encode: Schema.toStandardSchemaV1(Schema.flip(json))
    +  "~encode": Schema.toStandardSchemaV1(Schema.flip(json))
     }
    ```

    A transforming schema without it fails with `give it a ~encode schema back to the saved form`.

  - **Values that transform** (a `Date`, a `Map`) save through a `"~encode"` from any library. Zod's comes from the new `references/zod.md` helper, built on Zod's own `safeEncode`: `Descriptor.ConstructedComponent(codec(z.codec(z.iso.datetime(), z.date(), { decode, encode })))`. With Valibot, ArkType, or any other Standard Schema library, write the reverse schema by hand:

    ```ts
    const Born = Descriptor.ConstructedComponent({
      "~standard": v.pipe(
        v.string(),
        v.isoTimestamp(),
        v.transform((text) => new Date(text))
      )["~standard"],
      "~encode": v.pipe(
        v.date(),
        v.transform((date) => date.toISOString())
      ),
    })("Game/Born");
    ```

  - **Handles and deadlines inside a game's schema** are built from their guards with a schema that narrows to the guard's type: `z.unknown().refine(Entity.isHandle(Root))` in Zod, `v.pipe(v.unknown(), v.guard(...))` in Valibot, `type("unknown").narrow(...)` in ArkType, `Schema.declare(...)` in Effect. The docs said `z.custom(guard)`, which types the value as `unknown`.

- Updated dependencies [3a195b7]
- Updated dependencies [d01a735]
- Updated dependencies [45458dc]
- Updated dependencies [c75daff]
- Updated dependencies [b77b17d]
- Updated dependencies [c20f20b]
- Updated dependencies [01959dd]
- Updated dependencies [637fa1f]
- Updated dependencies [44e9b42]
  - @typeonce/ritmo@0.15.0

## 0.14.0

### Minor Changes

- dbfbd9d: **New package: `@typeonce/ritmo-netcode`, online multiplayer.** A session per peer exchanges inputs over a `NetworkLink` and ticks the simulation with every seat's input: `Netcode.rollback` runs at once on guesses and rolls back with the runtime's checkpoints when real input contradicts one; `Netcode.lockstep` waits for every seat. Seat 0 starts the match and every resync from one save that every peer restores at the same tick; `session.rate` slows the peer that runs ahead; peers compare checksums of confirmed ticks, and a mismatch stops the session with `Desynced` until `resync()`.

  ```ts
  const seats = Netcode.seats(PlayerInput, { count: 2, idle })                       // the simulation's input source
  const session = Netcode.rollback(runtime, { simulate, seats: seats.value, seat, links: [WebSocketNetworkLink.make(socket)], hostClock, step })
  FixedLoop.start({ ..., rate: session.value.rate, update: session.value.update({ input: readInput, onHalted: report }) })
  ```

  - Transports: `WebSocketNetworkLink.make(socket)` (a relay; the browser's, Node's, Deno's, or Bun's WebSocket), `WebRtcNetworkLink.make(channel)` (between peers), `MemoryNetworkLink.make(...)` (seeded latency, jitter, and loss, for headless tests), or any `{ send, receive, status }`.
  - What does not compile: a rollback simulation that cannot be rewound, one whose requirements the runtime does not provide, and a runtime that cannot save. What fails at construction, as a typed `Result`: a seat out of range, seats another session took or the runtime does not provide, and a `maxRollback` beyond the checkpoints the runtime keeps.
  - The skill's `playbooks/netcode.md` now drives the package instead of a hand-written loop.

  **Core:**

  - `FixedLoop.start` takes `rate`, read once per frame, within `FixedLoop.rateRange` (0.9 to 1.1): how fast host time runs into the accumulator, for a networked session's pacing. A value outside the range stops the loop with an `InvalidRate` failure, a new member of `FixedLoop.Failure`.
  - **`runtime.restore` sets the next entity id to the save's**, where it used to keep the higher of the save's and the runtime's own. The same save restored in two runtimes now allocates the same ids afterwards, whatever each held before; peers of a networked game need it. A handle kept from before a restore may now name an entity spawned after it: drop handles across a restore, as their ids could already name restored entities.

  **Lint:** `keep-simulation-headless` reports `WebSocket`, `RTCPeerConnection`, and `RTCDataChannel` with their own message: online play runs the simulation under a netcode session, and remote input goes through `Netcode.seats`, never `runtime.send(...)`.

  **Devtools:** `Desync.compare(mine, theirs)` lists every difference between two saves of a tick, entities by id and values by path: the report for a `Desynced` session made with `keepSnapshots: true`.

### Patch Changes

- Updated dependencies [c3719a5]
- Updated dependencies [70d054e]
- Updated dependencies [adb4066]
- Updated dependencies [97e95fb]
- Updated dependencies [dbfbd9d]
- Updated dependencies [343660e]
- Updated dependencies [d24258e]
- Updated dependencies [e169263]
- Updated dependencies [cfe332a]
- Updated dependencies [8aa1e85]
  - @typeonce/ritmo@0.14.0
  - @typeonce/ritmo-math@0.14.0
