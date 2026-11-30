import type { Result } from "@typeonce/ritmo"
import { Angle, Box2, Collide2, FlowField, Scalar, Segment2, Vec2 } from "@typeonce/ritmo-math"
import { describe, expect, it } from "tstyche"

declare const field: FlowField.FlowField
const a: Vec2.Vec2 = { x: 1, y: 2 }
const b: Vec2.Vec2 = { x: 3, y: 4 }

describe("Vec2", () => {
  it("types all vector arithmetic, rotation, measurement, and steering helpers", () => {
    expect(Vec2.zero).type.toBe<Vec2.Vec2>()
    expect(Vec2.add(a, b)).type.toBe<Vec2.Vec2>()
    expect(Vec2.subtract(a, b)).type.toBe<Vec2.Vec2>()
    expect(Vec2.scale(a, 2)).type.toBe<Vec2.Vec2>()
    expect(Vec2.rotate(a, Math.PI / 2)).type.toBe<Vec2.Vec2>()
    expect(Vec2.perpendicular(a)).type.toBe<Vec2.Vec2>()
    expect(Vec2.dot(a, b)).type.toBe<number>()
    expect(Vec2.fromAngle(1)).type.toBe<Vec2.Vec2>()
    expect(Vec2.angle(a)).type.toBe<number>()
    expect(Vec2.length(a)).type.toBe<number>()
    expect(Vec2.lengthSquared(a)).type.toBe<number>()
    expect(Vec2.distance(a, b)).type.toBe<number>()
    expect(Vec2.distanceSquared(a, b)).type.toBe<number>()
    expect(Vec2.normalizeOr(a, Vec2.zero)).type.toBe<Vec2.Vec2>()
    expect(Vec2.lerp(a, b, 0.5)).type.toBe<Vec2.Vec2>()
    expect(Vec2.moveToward(a, b, 1)).type.toBe<Vec2.Vec2>()
    expect(Vec2.clampLength(a, 5)).type.toBe<Vec2.Vec2>()
    expect(Vec2.decayToward(a, b, 4, 1 / 60)).type.toBe<Vec2.Vec2>()
  })

  it("rejects malformed vectors and wrong arity across Vec2", () => {
    // @ts-expect-error Property 'y' is missing
    Vec2.add({ x: 1 }, b)
    // @ts-expect-error Property 'x' is missing
    Vec2.subtract(a, { y: 4 })
    // @ts-expect-error Argument of type 'Vec2' is not assignable to parameter of type 'number'
    Vec2.scale(a, b)
    // @ts-expect-error Argument of type 'string' is not assignable to parameter of type 'number'
    Vec2.rotate(a, "90deg")
    // @ts-expect-error Property 'y' is missing
    Vec2.perpendicular({ x: 1 })
    // @ts-expect-error Expected 2 arguments, but got 1
    Vec2.dot(a)
    // @ts-expect-error Expected 1 arguments, but got 2
    Vec2.fromAngle(1, 10)
    // @ts-expect-error Property 'y' is missing
    Vec2.angle({ x: 1 })
    // @ts-expect-error Property 'y' is missing
    Vec2.length({ x: 1 })
    // @ts-expect-error Property 'y' is missing
    Vec2.lengthSquared({ x: 1 })
    // @ts-expect-error Expected 2 arguments, but got 1
    Vec2.distance(a)
    // @ts-expect-error Expected 2 arguments, but got 1
    Vec2.distanceSquared(a)
    // @ts-expect-error Expected 2 arguments, but got 1
    Vec2.normalizeOr(a)
    // @ts-expect-error Expected 3 arguments, but got 2
    Vec2.lerp(a, b)
    // @ts-expect-error Expected 3 arguments, but got 2
    Vec2.moveToward(a, b)
    // @ts-expect-error Argument of type 'Vec2' is not assignable to parameter of type 'number'
    Vec2.clampLength(a, b)
    // @ts-expect-error Expected 4 arguments, but got 3
    Vec2.decayToward(a, b, 4)
  })
})

describe("Angle", () => {
  it("wraps and turns plain numbers", () => {
    expect(Angle.wrap(4)).type.toBe<number>()
    expect(Angle.turnToward(0, 1, 0.1)).type.toBe<number>()
    // @ts-expect-error Argument of type '{ x: number; y: number; }' is not assignable to parameter of type 'number'
    Angle.wrap({ x: 1, y: 0 })
    // @ts-expect-error Expected 3 arguments, but got 2
    Angle.turnToward(0, 1)
    // @ts-expect-error Argument of type 'string' is not assignable to parameter of type 'number'
    Angle.turnToward(0, 1, "0.1")
  })
})

describe("Scalar", () => {
  it("moves plain numbers toward a target", () => {
    expect(Scalar.moveToward(0, 10, 1)).type.toBe<number>()
    expect(Scalar.lerp(0, 10, 0.5)).type.toBe<number>()
    expect(Scalar.decayToward(0, 10, 4, 1 / 60)).type.toBe<number>()
    // @ts-expect-error Expected 4 arguments, but got 3
    Scalar.decayToward(0, 10, 4)
    // @ts-expect-error Argument of type '{ x: number; y: number; }' is not assignable to parameter of type 'number'
    Scalar.moveToward({ x: 0, y: 0 }, 10, 1)
    // @ts-expect-error Expected 3 arguments, but got 2
    Scalar.lerp(0, 10)
  })

  it("Scalar.spring carries its state as a record and returns the next one", () => {
    const spec: Scalar.SpringSpec = { frequencyHz: 3, dampingRatio: 0.3 }
    expect(Scalar.spring({ value: 0, velocity: 0 }, 1, spec, 1 / 60)).type.toBe<Scalar.Spring>()
    expect(Scalar.spring(Scalar.spring({ value: 0, velocity: 0 }, 1, spec, 1 / 60), 1, spec, 1 / 60)).type.toBe<Scalar.Spring>()
    // @ts-expect-error Argument of type 'number' is not assignable to parameter of type 'Spring'
    Scalar.spring(0, 1, spec, 1 / 60)
    // @ts-expect-error Property 'velocity' is missing
    Scalar.spring({ value: 0 }, 1, spec, 1 / 60)
    // @ts-expect-error 'frequency' does not exist in type 'SpringSpec'
    Scalar.spring({ value: 0, velocity: 0 }, 1, { frequency: 3, damping: 0.3 }, 1 / 60)
    // @ts-expect-error Expected 4 arguments, but got 3
    Scalar.spring({ value: 0, velocity: 0 }, 1, spec)
  })
})

describe("Box2 and Segment2", () => {
  it("types all Box2 helpers and rejects incomplete shapes", () => {
    const box = Box2.around(0, 0, 1, 1)
    expect(box).type.toBe<Box2.Box2>()
    expect(Box2.overlapsCircle(box, a, 1)).type.toBe<boolean>()
    expect(Box2.closestPoint(box, a)).type.toBe<Vec2.Vec2>()
    // @ts-expect-error Expected 4 arguments, but got 3
    Box2.around(0, 0, 1)
    // @ts-expect-error Property 'maxY' is missing
    Box2.overlapsCircle({ minX: 0, minY: 0, maxX: 1 }, a, 1)
    // @ts-expect-error Property 'maxY' is missing
    Box2.closestPoint({ minX: 0, minY: 0, maxX: 1 }, a)
  })

  it("types all Segment2 helpers and rejects incomplete shapes", () => {
    const wall = Segment2.between(a, b)
    expect(wall).type.toBe<Segment2.Segment2>()
    expect(Segment2.closestPoint(wall, a)).type.toBe<Vec2.Vec2>()
    expect(Segment2.overlapsCircle(wall, a, 1)).type.toBe<boolean>()
    // @ts-expect-error Property 'y' is missing
    Segment2.between({ x: 0 }, b)
    // @ts-expect-error Property 'by' is missing
    Segment2.closestPoint({ ax: 0, ay: 0, bx: 1 }, a)
    // @ts-expect-error Expected 3 arguments, but got 2
    Segment2.overlapsCircle(wall, a)
  })
})

describe("Collide2", () => {
  const box = Box2.around(0, 0, 1, 1)
  const wall = Segment2.between({ x: 0, y: 0 }, { x: 4, y: 3 })

  it("types all sweep, overlap, pushOut, and moveCircle helpers", () => {
    expect(Collide2.defaultSkin).type.toBe<0.01>()
    expect(Collide2.overlapsCircleCircle(a, 1, b, 1)).type.toBe<boolean>()
    expect(Collide2.sweepCircleBox(a, b, 1, box)).type.toBe<Collide2.Hit | undefined>()
    expect(Collide2.sweepCircleSegment(a, b, 1, wall)).type.toBe<Collide2.Hit | undefined>()
    expect(Collide2.sweepCircle(a, b, 0, { boxes: [box], segments: [wall] })).type.toBe<Collide2.Hit | undefined>()
    expect(Collide2.sweepCircleCircle(a, b, 1, { x: 3, y: 0 }, 1)).type.toBe<number | undefined>()
    expect(Collide2.pushOut(a, 1, {})).type.toBe<Vec2.Vec2>()
    expect(Collide2.pushOut(a, 1, { boxes: [box] }, 0.02)).type.toBe<Vec2.Vec2>()
    expect(Collide2.moveCircle(a, b, 1, { boxes: [box] })).type.toBe<Collide2.MoveResult>()
    expect(Collide2.moveCircle(a, b, 1, { segments: [wall] }, 0.02)).type.toBe<Collide2.MoveResult>()
  })

  it("rejects raw wall arrays and invalid shapes across Collide2", () => {
    // A ray against a circle is sweepCircleCircle with radius 0; the loose-number helper is internal.
    // @ts-expect-error Property 'rayCircle' does not exist
    Collide2.rayCircle(0, 0, 1, 0, 3, 0, 1)
    // @ts-expect-error Expected 4 arguments, but got 3
    Collide2.overlapsCircleCircle(a, 1, b)
    // @ts-expect-error Property 'maxY' is missing
    Collide2.sweepCircleBox(a, b, 1, { minX: 0, minY: 0, maxX: 1 })
    // @ts-expect-error Property 'by' is missing
    Collide2.sweepCircleSegment(a, b, 1, { ax: 0, ay: 0, bx: 1 })
    // @ts-expect-error pass walls by kind: { boxes: walls } or { segments: walls }
    Collide2.sweepCircle(a, b, 1, [box])
    // @ts-expect-error Expected 5 arguments, but got 4
    Collide2.sweepCircleCircle(a, b, 1, { x: 3, y: 0 })
    // @ts-expect-error Property 'maxY' is missing
    Collide2.pushOut(a, 1, { boxes: [{ minX: 0, minY: 0, maxX: 1 }] })
    // @ts-expect-error Property 'by' is missing
    Collide2.moveCircle(a, b, 1, { segments: [{ ax: 0, ay: 0, bx: 1 }] })
    // @ts-expect-error pass walls by kind: { boxes: walls } or { segments: walls }
    Collide2.moveCircle(a, b, 1, [box])
  })
})

describe("FlowField", () => {
  it("types FlowField construction and queries and rejects misuse", () => {
    expect(FlowField.make(16)).type.toBe<Result.Result<FlowField.FlowField, FlowField.InvalidCellSize>>()
    expect(field.cellSize).type.toBe<number>()
    expect(field.setWalls([Box2.around(0, 0, 1, 1)], 0.5)).type.toBe<void>()
    expect(field.setGoal({ x: 0, y: 0 })).type.toBe<void>()
    expect(field.way({ x: 0, y: 0 })).type.toBe<Vec2.Vec2 | undefined>()
    expect(field.distance({ x: 0, y: 0 })).type.toBe<number | undefined>()
    // @ts-expect-error Property 'setGoal' does not exist on type 'Result<FlowField, InvalidCellSize>'
    FlowField.make(16).setGoal({ x: 0, y: 0 })
    // @ts-expect-error Argument of type 'string' is not assignable to parameter of type 'number'
    FlowField.make("16")
    // @ts-expect-error Expected 2 arguments, but got 1
    field.setWalls([Box2.around(0, 0, 1, 1)])
    // @ts-expect-error Property 'y' is missing
    field.setGoal({ x: 0 })
    // @ts-expect-error Property 'y' is missing
    field.way({ x: 0 })
    // @ts-expect-error Property 'y' is missing
    field.distance({ x: 0 })
  })
})
