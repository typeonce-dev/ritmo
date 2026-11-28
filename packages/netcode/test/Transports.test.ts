import { describe, expect, it } from "vitest"
import { HostClock } from "@typeonce/ritmo"
import { Netcode, NetworkLink, WebRtcNetworkLink, WebSocketNetworkLink } from "@typeonce/ritmo-netcode"

import { makePeer, pressed, simulate, step } from "./game.ts"

/** A stand-in for a WebSocket or a data channel: the test opens, delivers, and closes it. */
const fake = <State>(initial: State) => {
  const listeners = new Map<string, Array<(event: { readonly data?: unknown; readonly reason?: string }) => void>>()
  const sent: Array<string> = []
  const socket = {
    readyState: initial,
    send: (data: string) => {
      sent.push(data)
    },
    addEventListener: (type: string, listener: (event: { readonly data?: unknown; readonly reason?: string }) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener])
    }
  }
  const emit = (type: string, event: { readonly data?: unknown; readonly reason?: string }) => {
    for (const listener of listeners.get(type) ?? []) listener(event)
  }
  return { socket, sent, emit }
}

describe("WebSocketNetworkLink.make", () => {
  it("sends while open, receives text, and reports the close reason", () => {
    const { socket, sent, emit } = fake(0)
    const link = WebSocketNetworkLink.make(socket)
    link.send("too early")
    socket.readyState = 1
    link.send("hello")
    emit("message", { data: "one" })
    emit("message", { data: new Uint8Array([1]) })
    emit("message", { data: "two" })
    expect(sent).toEqual(["hello"])
    expect(link.receive()).toEqual(["one", "two"])
    expect(link.receive()).toEqual([])
    expect(link.status()).toEqual(NetworkLink.open)
    socket.readyState = 3
    emit("close", { reason: "server restarted" })
    expect(link.status()).toEqual(NetworkLink.closed("server restarted"))
  })

})

describe("WebSocketNetworkLink.shared", () => {
  it("splits one socket: neither the session nor the game sees the other's messages", () => {
    const { socket, sent, emit } = fake(1)
    const { link, channel } = WebSocketNetworkLink.shared(socket)
    channel.send("{\"lobby\":\"ready\"}")
    link.send("{\"v\":7}")
    // The game's own text goes as it is; the session's carries the mark.
    expect(sent).toEqual(["{\"lobby\":\"ready\"}", "\u0001{\"v\":7}"])
    expect(sent.map(WebSocketNetworkLink.isSession)).toEqual([false, true])
    emit("message", { data: "{\"lobby\":\"start\"}" })
    emit("message", { data: "\u0001{\"from\":1}" })
    emit("message", { data: new Uint8Array([1, 2]) })
    emit("message", { data: "plain text" })
    emit("message", { data: "" })
    emit("message", { data: "\u0001{\"from\":2}" })
    expect(link.receive()).toEqual(["{\"from\":1}", "{\"from\":2}"])
    expect(channel.receive()).toEqual(["{\"lobby\":\"start\"}", "plain text", ""])
    expect(link.receive()).toEqual([])
    expect(channel.receive()).toEqual([])
  })

  it("drops what is sent while the socket is not open, and closes both with the socket", () => {
    const { socket, sent, emit } = fake(0)
    const { link, channel } = WebSocketNetworkLink.shared(socket)
    link.send("too early")
    channel.send("too early")
    expect(sent).toEqual([])
    socket.readyState = 1
    expect(link.status()).toEqual(NetworkLink.open)
    expect(channel.status()).toEqual(NetworkLink.open)
    socket.readyState = 3
    emit("close", { reason: "room closed" })
    expect(link.status()).toEqual(NetworkLink.closed("room closed"))
    expect(channel.status()).toEqual(NetworkLink.closed("room closed"))
  })

  it("fails with ReservedPrefix for a dynamic game text that would read as the session's", () => {
    const { socket, sent } = fake(1)
    const { channel } = WebSocketNetworkLink.shared(socket)
    const bad: string = "\u0001{}"
    const res = channel.send(bad)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatchObject({ _tag: "ReservedPrefix", text: "\u0001{}" })
    expect(sent).toEqual([])
  })

  it("tells the relay which texts are the session's", () => {
    expect(WebSocketNetworkLink.isSession("\u0001{\"v\":7}")).toBe(true)
    expect(WebSocketNetworkLink.isSession(JSON.stringify({ k: "\u0001" }))).toBe(false)
    expect(WebSocketNetworkLink.isSession(JSON.stringify("\u0001"))).toBe(false)
    expect(WebSocketNetworkLink.isSession("")).toBe(false)
    expect(WebSocketNetworkLink.isSession("x\u0001")).toBe(false)
  })

  it("plays a match of two through a relay that forwards the session's messages and answers the lobby's itself", () => {
    const hostClock = HostClock.test()
    const sockets = [fake(1), fake(1)]
    // The room: a session message goes to the other page untouched; the lobby's are the room's to answer.
    const room: Array<unknown> = []
    const relay = () => {
      for (const [from, one] of sockets.entries()) {
        for (const text of one.sent.splice(0)) {
          if (WebSocketNetworkLink.isSession(text)) sockets[1 - from]!.emit("message", { data: text })
          else {
            room.push(JSON.parse(text))
            for (const each of sockets) each.emit("message", { data: JSON.stringify({ echo: JSON.parse(text) }) })
          }
        }
      }
    }
    const lobby: Array<Array<unknown>> = [[], []]
    const peers = sockets.map((one, seat) => {
      const { link, channel } = WebSocketNetworkLink.shared(one.socket)
      const peer = makePeer({ setUp: seat === 0 })
      const session = Netcode.rollback(peer.make, { simulate, seats: peer.seats, seat, links: [link], hostClock, step, checksumEvery: 10, hidden: "none" })
      if (!session.ok) throw new Error(session.error.reason)
      return { ...peer, session: session.value, channel }
    })
    for (let at = 0; at < 240; at++) {
      // The lobby keeps talking during the match.
      if (at % 30 === 0) for (const [seat, peer] of peers.entries()) peer.channel.send(JSON.stringify({ chat: at, from: seat }))
      for (const [seat, peer] of peers.entries()) {
        expect(peer.session.advance(pressed(seat, at)).ok).toBe(true)
        for (const text of peer.channel.receive()) lobby[seat]!.push(JSON.parse(text))
      }
      relay()
      hostClock.adjust(step.dt * 1000)
    }
    for (const peer of peers) {
      const status = peer.session.status()
      expect(status.dropped).toBe(0)
      expect(status.verified).toBeGreaterThan(150)
    }
    expect(room).toHaveLength(16)
    // Every page saw every echo of the room, and nothing of the session.
    for (const seen of lobby) expect(seen).toEqual(room.map((message) => ({ echo: message })))
  })
})

describe("WebRtcNetworkLink.make", () => {
  it("sends while open, receives text, and closes with the channel", () => {
    const { socket, sent, emit } = fake<"connecting" | "open" | "closing" | "closed">("connecting")
    const link = WebRtcNetworkLink.make(socket)
    link.send("too early")
    socket.readyState = "open"
    link.send("hello")
    emit("message", { data: "one" })
    expect(sent).toEqual(["hello"])
    expect(link.receive()).toEqual(["one"])
    socket.readyState = "closing"
    expect(link.status()._tag).toBe("Closed")
  })
})
