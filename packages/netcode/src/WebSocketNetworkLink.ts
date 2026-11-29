/**
 * A `NetworkLink` over a WebSocket the game already opened: to a relay
 * server that forwards every message to the other peers of the match.
 *
 * The socket is passed in, so nothing reads a global: the browser's
 * `WebSocket`, Node's (22 and later), Deno's, and Bun's all fit. Where to
 * connect, when to retry, and how the server groups peers into a match stay
 * with the game. A WebSocket delivers in order and loses nothing while it
 * is open, so it is the simplest transport; under packet loss its in-order
 * delivery holds up later messages, where `WebRtcNetworkLink` does not.
 *
 * - `make(socket)`: a socket that carries the match alone.
 * - `shared(socket)`: one socket for the game's own messages (a lobby) and
 *   the match. The session's messages are framed, so the page and the relay
 *   tell them apart: the relay forwards every text for which `isSession`
 *   holds to the other peers as it is, and handles the rest itself.
 *
 * @module WebSocketNetworkLink
 * @docGroup netcode
 *
 * @example
 * ```ts
 * // The game's own start: `Netcode.rollback(runtime, { ...options, links })` (see `Netcode`).
 * declare const startMatch: (links: ReadonlyArray<NetworkLink.NetworkLink>) => void
 * // ---cut---
 * const socket = new WebSocket("wss://relay.example.com/match/42")
 * socket.addEventListener("open", () => startMatch([WebSocketNetworkLink.make(socket)]))
 * ```
 */
import * as Result from "@typeonce/ritmo/Result"

import * as NetworkLink from "./NetworkLink.ts"

/** What the link needs from a WebSocket. */
export interface Socket {
  /** 0 connecting, 1 open, 2 closing, 3 closed. */
  readonly readyState: number
  send(data: string): void
  addEventListener(type: "message" | "close", listener: (event: { readonly data?: unknown; readonly reason?: string }) => void): void
}

const OPEN = 1

/**
 * The first character of every session message on a shared socket. A JSON
 * text never starts with it, and neither may any text of the game's own.
 */
const mark = "\u0001"

/** Whether the socket closed, and why: the link and the game's channel of one socket close together. */
const watchClose = (socket: Socket): (() => NetworkLink.Status) => {
  let closedReason: string | undefined
  socket.addEventListener("close", (event) => {
    closedReason ??= event.reason === undefined || event.reason === "" ? "the WebSocket closed" : event.reason
  })
  return () => {
    if (closedReason !== undefined) return NetworkLink.closed(closedReason)
    return socket.readyState > OPEN ? NetworkLink.closed("the WebSocket closed") : NetworkLink.open
  }
}

/**
 * A link that sends and receives over `socket`, which carries the match
 * alone: it reads every text message. Messages that are not text are
 * ignored. For a socket that also carries the game's own messages, use
 * {@link shared}.
 */
export const make = (socket: Socket): NetworkLink.NetworkLink => {
  let inbox: Array<string> = []
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") inbox.push(event.data)
  })
  return {
    send: (message) => {
      if (socket.readyState === OPEN) socket.send(message)
    },
    receive: () => {
      const arrived = inbox
      inbox = []
      return arrived
    },
    status: watchClose(socket)
  }
}

/**
 * Why `GameChannel.send` rejected a message: its first character is `"\u0001"`,
 * which marks the session's own messages on a shared socket.
 */
export interface ReservedPrefix {
  readonly _tag: "ReservedPrefix"
  readonly text: string
  readonly reason: string
}

/**
 * Rejects a literal string starting with `"\u0001"` at compile time; dynamic
 * strings are checked at runtime and return `Result.failure(ReservedPrefix)`.
 */
export type GameChannelText<T extends string> =
  T extends `\u0001${string}`
    ? "a text sent on a shared socket cannot start with \"\\u0001\" (reserved for session framing): send JSON, or start it with any other character"
    : T

/**
 * The game's own messages on a socket {@link shared} with a session: a
 * lobby's, a chat's, the room's. Polled like a link, so it never sees a
 * session message, and the link never sees one of these.
 */
export interface GameChannel {
  /**
   * Sends `text` as it is, while the socket is open (dropped otherwise, as a
   * link's message is). A literal text starting with `"\u0001"` does not
   * compile; a dynamic string starting with it fails with {@link ReservedPrefix}.
   */
  readonly send: <const T extends string>(text: GameChannelText<T>) => Result.Result<void, ReservedPrefix>
  /** Every text of the game's own that arrived since the previous call, in arrival order. Read it each frame, or they pile up. */
  readonly receive: () => ReadonlyArray<string>
  /** Whether the socket is still open: the same status as the link's. */
  readonly status: () => NetworkLink.Status
}

/** One socket split in two by {@link shared}: the session's link and the game's own channel. */
export interface Shared {
  readonly link: NetworkLink.NetworkLink
  readonly channel: GameChannel
}

/**
 * One socket for the game's own messages and a match: `link` goes to the
 * session, `channel` to the game (a lobby on the same room). The link
 * frames every message it sends with a reserved first character, and reads
 * only the texts that carry it, without it; the channel sends and reads
 * every other text as it is. Messages that are not text are ignored. Both
 * read closed once the socket closes.
 *
 * The relay forwards every text for which {@link isSession} holds to the
 * other peers of the match untouched, and handles the rest itself. The
 * framing is part of the session protocol: pages and relay run the same
 * release, as for any protocol change.
 *
 * @example
 * ```ts
 * declare const startMatch: (links: ReadonlyArray<NetworkLink.NetworkLink>) => void
 * declare const lobby: { show(message: unknown): void }
 * // ---cut---
 * const socket = new WebSocket("wss://relay.example.com/room/42")
 * const { link, channel } = WebSocketNetworkLink.shared(socket)
 * startMatch([link])
 * channel.send(JSON.stringify({ ready: true }))
 * // Each frame, or on a timer while no match runs: the lobby's messages, never the session's.
 * for (const text of channel.receive()) lobby.show(JSON.parse(text))
 * ```
 */
export const shared = (socket: Socket): Shared => {
  let session: Array<string> = []
  let game: Array<string> = []
  socket.addEventListener("message", (event) => {
    const data = event.data
    if (typeof data !== "string") return
    if (isSession(data)) session.push(data.slice(1))
    else game.push(data)
  })
  const status = watchClose(socket)
  return {
    link: {
      send: (message) => {
        if (socket.readyState === OPEN) socket.send(mark + message)
      },
      receive: () => {
        const arrived = session
        session = []
        return arrived
      },
      status
    },
    channel: {
      send: (text) => {
        const value = text as string
        if (isSession(value)) {
          return Result.failure({
            _tag: "ReservedPrefix",
            text: value,
            reason: "a text the game sends on a shared socket cannot start with \"\\u0001\", which marks the session's messages: send JSON, or start it with any other character"
          })
        }
        if (socket.readyState === OPEN) socket.send(value)
        return Result.success(undefined)
      },
      receive: () => {
        const arrived = game
        game = []
        return arrived
      },
      status
    }
  }
}

/**
 * Whether `text`, a text message on a socket {@link shared} with a session,
 * is the session's. The one rule a relay (game code: a Cloudflare Worker, a
 * Node server) uses on such a socket: forward a session message to the
 * other peers of the match as it is, and handle every other text itself.
 *
 * @example
 * ```ts
 * declare const room: { readonly others: (from: WebSocket) => ReadonlyArray<WebSocket>; readonly handle: (from: WebSocket, text: string) => void }
 * declare const from: WebSocket
 * declare const text: string
 * // ---cut---
 * // In the relay, for each text message from a page:
 * if (WebSocketNetworkLink.isSession(text)) for (const other of room.others(from)) other.send(text)
 * else room.handle(from, text) // the lobby's: JSON.parse(text), ...
 * ```
 */
export const isSession = (text: string): boolean => text.charCodeAt(0) === 1
