import { describe, expect, it } from "vitest"

import { Ops } from "@typeonce/ritmo"
import { Vec2 } from "@typeonce/ritmo-math"

describe("Vec2", () => {
  it("normalizes to the caller's fallback at zero", () => {
    expect(Vec2.normalizeOr({ x: 0, y: 0 }, { x: 1, y: 0 })).toEqual({ x: 1, y: 0 })
    expect(Vec2.normalizeOr({ x: 0, y: -2 }, Vec2.zero)).toEqual({ x: 0, y: -1 })
  })

  it("steers without overshooting, and caps lengths", () => {
    expect(Vec2.moveToward({ x: 0, y: 0 }, { x: 10, y: 0 }, 4)).toEqual({ x: 4, y: 0 })
    expect(Vec2.moveToward({ x: 0, y: 0 }, { x: 10, y: 0 }, 40)).toEqual({ x: 10, y: 0 })
    expect(Vec2.clampLength({ x: 30, y: 40 }, 5)).toEqual({ x: 3, y: 4 })
    expect(Vec2.clampLength({ x: 3, y: 4 }, 10)).toEqual({ x: 3, y: 4 })
  })

  it("counts a limit below 0 as 0, as Scalar.moveToward and Angle.turnToward do, never reversing", () => {
    // A speed gone negative (a slow effect minus friction) stops the point instead of moving it away.
    const current = { x: 0, y: 0 }
    const target = { x: 10, y: 0 }
    expect(Vec2.moveToward(current, target, -1)).toBe(current)
    expect(Vec2.moveToward(current, target, 0)).toBe(current)
    expect(Vec2.moveToward(current, target, Number.NaN)).toBe(current)
    // A cap below 0 leaves no length, never the flipped vector.
    expect(Vec2.clampLength({ x: 3, y: 4 }, -1)).toEqual({ x: 0, y: 0 })
    expect(Vec2.clampLength({ x: -3, y: -4 }, 0)).toEqual({ x: 0, y: 0 })
    expect(Vec2.clampLength({ x: 3, y: 4 }, Number.NaN)).toEqual({ x: 0, y: 0 })
    expect(Vec2.clampLength({ x: 0, y: 0 }, -1)).toEqual({ x: 0, y: 0 })
    expect(Vec2.clampLength({ x: Number.NaN, y: 4 }, -1)).toEqual({ x: Number.NaN, y: 0 })
  })

  it("turns a quarter turn exactly with perpendicular, the 2D cross product through dot", () => {
    expect(Vec2.perpendicular({ x: 3, y: 4 })).toEqual({ x: -4, y: 3 })
    expect(Vec2.perpendicular(Vec2.perpendicular({ x: 3, y: 4 }))).toEqual({ x: -3, y: -4 })
    // Left of the forward direction is positive, right is negative.
    const forward = { x: 1, y: 0 }
    expect(Vec2.dot(Vec2.perpendicular(forward), { x: 5, y: 2 })).toBe(2)
    expect(Vec2.dot(Vec2.perpendicular(forward), { x: 5, y: -2 })).toBe(-2)
  })

  it("goes between angles and unit vectors through Ops", () => {
    expect(Vec2.fromAngle(0)).toEqual({ x: 1, y: 0 })
    expect(Vec2.length(Vec2.fromAngle(2.5))).toBeCloseTo(1, 15)
    expect(Vec2.angle({ x: 0, y: 2 })).toBe(Math.PI / 2)
    expect(Vec2.angle({ x: -1, y: 0 })).toBe(Math.PI)
    expect(Vec2.angle(Vec2.fromAngle(-2))).toBeCloseTo(-2, 15)
  })

  it("gives 0 for the zero vector and never -0 or a flip to -π from a negative zero", () => {
    expect(Object.is(Vec2.angle({ x: 0, y: 0 }), 0)).toBe(true)
    expect(Object.is(Vec2.angle({ x: -0, y: -0 }), 0)).toBe(true)
    expect(Object.is(Vec2.angle({ x: -0, y: 0 }), 0)).toBe(true)
    expect(Object.is(Vec2.angle({ x: 1, y: -0 }), 0)).toBe(true)
    expect(Vec2.angle({ x: -1, y: -0 })).toBe(Math.PI)
  })

  it("decays toward a target the same way at any step rate, along the straight line", () => {
    const current = { x: 10, y: -20 }
    const target = { x: 0, y: 0 }
    const once = Vec2.decayToward(current, target, 3, 0.5)
    const factor = Ops.exp(-1.5)
    expect(once).toEqual({ x: 10 * factor, y: -20 * factor })
    let stepped = current
    for (let step = 0; step < 50; step++) stepped = Vec2.decayToward(stepped, target, 3, 0.01)
    expect(stepped.x).toBeCloseTo(once.x, 12)
    expect(stepped.y).toBeCloseTo(once.y, 12)
    expect(stepped.y / stepped.x).toBeCloseTo(-2, 12)
  })

  it("keeps current without time or rate, and reaches the target at an infinite rate", () => {
    const current = { x: 1, y: 2 }
    const target = { x: 5, y: 5 }
    expect(Vec2.decayToward(current, target, 3, 0)).toBe(current)
    expect(Vec2.decayToward(current, target, 0, 1)).toBe(current)
    expect(Vec2.decayToward(current, target, -3, 1)).toBe(current)
    expect(Vec2.decayToward(current, target, 3, -1)).toBe(current)
    expect(Vec2.decayToward(current, target, Number.NaN, 1)).toBe(current)
    expect(Vec2.decayToward(current, target, Infinity, 0)).toBe(current)
    expect(Vec2.decayToward(current, target, Infinity, 1 / 60)).toBe(target)
  })
})
