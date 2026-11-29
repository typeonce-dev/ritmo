---
"@typeonce/ritmo-netcode": minor
---

**`WebSocketNetworkLink.shared(socket)` shares one socket between a match and the game's own messages.** A page usually keeps one WebSocket to its room for the lobby and the match, and `make(socket)` takes every text message on the socket, so a game had to write its own `NetworkLink` to tell them apart. `shared` splits the socket into `link`, for the session, and `channel`, for the game's own texts (`GameChannel`: `send`, `receive`, `status`, polled like a link). Neither sees the other's messages:

```ts
const { link, channel } = WebSocketNetworkLink.shared(socket)
channel.send(JSON.stringify({ ready: true }))
for (const text of channel.receive()) lobby.show(JSON.parse(text))
```

The link frames each session message with a reserved first character, `"\u0001"`, that a JSON text never starts with; `channel.send` rejects literal strings starting with `"\u0001"` at compile time and returns `Result<void, ReservedPrefix>` for dynamic strings. The relay (the game's own server) needs one rule: forward a text for which `WebSocketNetworkLink.isSession(text)` holds to the other peers as it is, and handle the rest itself. The framing is part of the session protocol, so the relay and every page run the same release, as the protocol version already requires. `make(socket)` is unchanged, for a socket that carries the match alone. A game with its own splitting link can replace it with `shared`.
