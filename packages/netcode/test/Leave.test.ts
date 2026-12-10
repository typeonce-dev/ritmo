import { describe, expect, it } from "vitest"
import { idle, pressed, type PlayerInput } from "./game.ts"
import { checksumOf, flaky, playOn, reference, reload, setUpMatch, settleOn, staying, stepMS, type MatchPeer } from "./match.ts"

type Match = ReturnType<typeof setUpMatch>

/** A seat without a driver fires on every tick, so the world shows the tick it left on. */
const left: PlayerInput = { dx: 2, fire: true }

/** `seat` quits on purpose: its session leaves, and its page advances no more. */
const quit = (match: Match, seat: number): void => {
  match.peers[seat]!.session.leave()
  match.departed.add(seat)
}

/** Frames until every staying peer names `seat` as left. */
const framesUntilOut = (match: Match, seat: number, most: number): number => {
  for (let at = 0; at < most; at++) {
    if (staying(match).every((peer) => peer.session.status().left[seat] !== undefined)) return at
    playOn(match, 1)
  }
  throw new Error(`seat ${seat} was not out after ${most} frames`)
}

/** Every staying peer names the same seats as left, and holds the world of one runtime that knew every input. */
const expectAgreement = (match: Match) => {
  const peers = staying(match)
  const out = peers[0]!.session.status().left
  for (const peer of peers) expect(peer.session.status().left).toEqual(out)
  const sums = reference(match.peers, Math.max(...peers.map((peer) => peer.session.status().tick)), out, match.options.left).sums
  for (const peer of peers) expect(checksumOf(peer)).toBe(sums[peer.session.status().tick])
  return out
}

const endedWith = (peer: MatchPeer) => {
  const advanced = peer.session.advance(idle)
  return advanced.ok ? undefined : advanced.error
}

describe("session.leave", () => {
  for (const mode of ["rollback", "lockstep"] as const) {
    it(`puts the seat out on every peer at once, with "left", and they play on (${mode})`, () => {
      // timeoutMS is the default five seconds: the others must not wait for it.
      const match = setUpMatch({ mode, count: 4, latencyMS: 40, jitterMS: 20, checksumEvery: 10, left })
      playOn(match, 90)
      quit(match, 2)
      // About one round trip, far inside timeoutMS.
      expect(framesUntilOut(match, 2, 30) * stepMS).toBeLessThan(500)
      for (const peer of staying(match)) expect(peer.session.status().left[2]?.reason).toBe("left")
      playOn(match, 120)
      settleOn(match)
      expect(match.halts).toEqual([])
      const out = expectAgreement(match)
      expect(out.map((one) => one?.reason)).toEqual([undefined, undefined, "left", undefined])
      // No save was needed: the match went on in its first epoch.
      for (const peer of staying(match)) expect(peer.session.status().epoch).toBe(1)
      // The seat that left is ended, for good.
      const ended = { _tag: "Disconnected", who: "self", seat: 2, reason: "left" }
      expect(endedWith(match.peers[2]!)).toMatchObject(ended)
    })
  }

  it("reaches a peer that missed the bye, through the others' reports", () => {
    const { down, wrap } = flaky()
    const match = setUpMatch({ mode: "rollback", count: 4, latencyMS: 40, jitterMS: 0, checksumEvery: 10, left, wrap })
    playOn(match, 90)
    // Seat 3 hears nothing while the host's bye is on its way: it learns from seats 1 and 2, which do not decide for it.
    down.add(3)
    quit(match, 0)
    playOn(match, 5)
    down.delete(3)
    expect(match.peers[3]!.session.status().left[0]).toBeUndefined()
    expect(framesUntilOut(match, 0, 60) * stepMS).toBeLessThan(1000)
    playOn(match, 60)
    settleOn(match)
    expect(match.halts).toEqual([])
    expect(expectAgreement(match).map((one) => one?.reason)).toEqual(["left", undefined, undefined, undefined])
  })

  it("ends the last other seat's session, naming the seat that left", () => {
    const match = setUpMatch({ mode: "lockstep", latencyMS: 20, jitterMS: 0 })
    playOn(match, 30)
    quit(match, 1)
    playOn(match, 5)
    expect(match.ended.get(0)).toMatchObject({ _tag: "Disconnected", who: "others", seat: 1, reason: "left" })
  })

  it("is idempotent, and lets go of the visibility", () => {
    const match = setUpMatch({ mode: "rollback", count: 3, latencyMS: 20, jitterMS: 0, hidden: { afterMS: 1000, policy: "stall" } })
    playOn(match, 60)
    const peer = match.peers[1]!
    expect(peer.visibility.listeners()).toBe(1)
    const before = peer.session.status().sent.messages
    peer.session.leave()
    const after = peer.session.status().sent.messages
    // Its last messages go out at once, in a few bundles against loss.
    expect(after).toBeGreaterThan(before)
    expect(peer.visibility.listeners()).toBe(0)
    // A second leave sends nothing and changes nothing; a hide is not heard.
    peer.session.leave()
    peer.visibility.hide()
    expect(peer.session.status().sent.messages).toBe(after)
    expect(peer.session.status().hidden[1]).toBe(false)
    match.departed.add(1)
    playOn(match, 30)
    expect(match.halts).toEqual([])
    for (const one of staying(match)) expect(one.session.status().left[1]?.reason).toBe("left")
  })

  it("before the match starts, ends the session, and seat 0 waits for a new one of the seat", () => {
    const match = setUpMatch({ mode: "rollback", count: 3, latencyMS: 20, jitterMS: 0 })
    // Seat 2 says hello once and leaves in the same frame: seat 0 hears both before it could start.
    playOn(match, 1, { skip: (seat) => seat !== 2 })
    quit(match, 2)
    expect(endedWith(match.peers[2]!)).toMatchObject({ _tag: "Disconnected", who: "self", seat: 2, reason: "left" })
    playOn(match, 60)
    expect(match.halts).toEqual([])
    for (const peer of staying(match)) {
      expect(peer.session.status().epoch).toBe(0)
      expect(peer.session.status().left).toEqual([undefined, undefined, undefined])
    }
    // The lobby seats someone again: a new session of seat 2 starts the match.
    match.departed.delete(2)
    reload(match, 2)
    playOn(match, 60, { input: pressed })
    settleOn(match)
    expect(match.halts).toEqual([])
    for (const peer of match.peers) expect(peer.session.status().epoch).toBe(1)
    expect(new Set(match.peers.map(checksumOf)).size).toBe(1)
  })
})
