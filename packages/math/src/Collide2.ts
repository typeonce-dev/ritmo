/**
 * Continuous collision for moving circles against static walls (axis-aligned
 * boxes and line segments) and circles.
 *
 * Movement is swept, not sampled: `sweepCircle` finds the first time of
 * contact along the whole displacement, so fast movers (dashes, projectiles)
 * cannot skip over a wall between two steps. `moveCircle` stops at walls and
 * slides along them. Walls are passed as {@link Walls}: `Box2` boxes for a
 * grid of rooms, `Segment2` segments for walls at any angle, or both.
 *
 * Every query returns `undefined` for "no contact", never throws, and
 * allocates only its result. Inputs are expected to be finite.
 *
 * @example
 * ```ts
 * declare const position: Vec2.Vec2, velocity: Vec2.Vec2
 * declare const radius: number, dt: number
 * declare const walls: ReadonlyArray<Box2.Box2>
 * declare const bumpedWall: () => void
 * // ---cut---
 * // Move a body by its velocity this step, sliding along the walls.
 * const moved = Collide2.moveCircle(position, Vec2.scale(velocity, dt), radius, { boxes: walls })
 * if (moved.blocked) bumpedWall()
 * ```
 *
 * @module Collide2
 * @docGroup helpers
 *
 * @categoryDescription Collision Types
 * Contacts and movement results.
 *
 * @categoryDescription Queries
 * First-contact sweeps and overlap tests.
 *
 * @categoryDescription Movement
 * Moving a circle through walls with sliding.
 */
import type { Box2 } from "./Box2.ts"
import * as Ops from "@typeonce/ritmo/Ops"
import type { Segment2 } from "./Segment2.ts"
import type { Vec2 } from "./Vec2.ts"

/**
 * A contact along a sweep.
 *
 * @category Collision Types
 */
export interface Hit {
  /** Fraction of the displacement travelled before contact, in [0, 1]. */
  readonly time: number
  /** Unit contact normal, pointing away from the wall. */
  readonly nx: number
  readonly ny: number
}

/**
 * The static walls a circle collides with: axis-aligned `boxes`, line
 * `segments`, or both. A missing list is no walls of that kind.
 *
 * @category Collision Types
 */
export interface Walls {
  readonly boxes?: ReadonlyArray<Box2>
  readonly segments?: ReadonlyArray<Segment2>
  /** Not a setting: an array of walls is passed by kind. */
  readonly length?: "pass walls by kind: { boxes: walls } or { segments: walls }"
}

const noBoxes: ReadonlyArray<Box2> = []
const noSegments: ReadonlyArray<Segment2> = []

/**
 * Where a moved circle ended up.
 *
 * @category Collision Types
 */
export interface MoveResult {
  readonly position: Vec2
  /**
   * Whether the move touched a wall on the way, not counting the push out of
   * a wall it started in. It does not say which wall, or whether the circle
   * rests on one now: probe for that with `sweepCircle` (see `moveCircle`).
   */
  readonly blocked: boolean
}

/**
 * The distance `pushOut` and `moveCircle` keep from walls after a contact
 * (in world units), so the next sweep starts outside the wall. Where another
 * wall leaves no room for it (a corner, a gap), `moveCircle` stays touching.
 *
 * @category Movement
 */
export const defaultSkin = 0.01

/**
 * Entry time in [0, 1] of the ray from (`ox`, `oy`) along (`dx`, `dy`) into
 * the circle at (`cx`, `cy`) of radius `r`, or `undefined` on a miss (or when
 * the ray starts inside or does not move). Internal: games use
 * {@link sweepCircleCircle}, which takes points and answers 0 for a start
 * inside.
 */
const rayCircle = (ox: number, oy: number, dx: number, dy: number, cx: number, cy: number, r: number): number | undefined => {
  const fx = ox - cx
  const fy = oy - cy
  const a = dx * dx + dy * dy
  const b = fx * dx + fy * dy
  const c = fx * fx + fy * fy - r * r
  if (a < 1e-12) return undefined
  const discriminant = b * b - a * c
  if (discriminant < 0) return undefined
  const t = (-b - Math.sqrt(discriminant)) / a
  return t >= 0 && t <= 1 ? t : undefined
}

// Scratch normal written by `sweepBoxScalar` and `sweepSegmentScalar` when they
// return a contact time in [0, 1], so `sweepCircle` and `moveCircle` never
// allocate intermediate `Hit` objects while scanning walls.
const hitOut = { nx: 0, ny: 0 }

/** Scalar core of {@link sweepCircleBox}: returns contact time in [0, 1] with normal in `hitOut`, or `-1`. */
const sweepBoxScalar = (
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  radius: number,
  box: Box2,
  bestTime: number
): number => {
  const minX = box.minX - radius
  const minY = box.minY - radius
  const maxX = box.maxX + radius
  const maxY = box.maxY + radius
  // Slab test against the expanded box.
  let enter = 0
  let exit = 1
  let nx = 0
  let ny = 0
  if (Math.abs(dx) < 1e-12) {
    if (ox <= minX || ox >= maxX) return -1
  } else {
    const inv = 1 / dx
    let t1 = (minX - ox) * inv
    let t2 = (maxX - ox) * inv
    let normal = -1
    if (t1 > t2) {
      const swap = t1
      t1 = t2
      t2 = swap
      normal = 1
    }
    // Entering at exactly 0 is a contact: a circle touching the face and
    // moving into it (a negative entry time means it is moving away).
    if (t1 > enter || (t1 === 0 && enter === 0)) {
      enter = 0 + t1
      nx = normal
      ny = 0
    }
    if (t2 < exit) exit = t2
    if (enter > exit || enter >= bestTime) return -1
  }
  if (Math.abs(dy) < 1e-12) {
    if (oy <= minY || oy >= maxY) return -1
  } else {
    const inv = 1 / dy
    let t1 = (minY - oy) * inv
    let t2 = (maxY - oy) * inv
    let normal = -1
    if (t1 > t2) {
      const swap = t1
      t1 = t2
      t2 = swap
      normal = 1
    }
    if (t1 > enter || (t1 === 0 && enter === 0)) {
      enter = 0 + t1
      nx = 0
      ny = normal
    }
    if (t2 < exit) exit = t2
    if (enter > exit || enter >= bestTime) return -1
  }
  // Contact point on the expanded box (the start, when it begins inside the
  // square expansion). In a corner region the real surface is the rounded
  // corner, so test the corner circle instead: a circle starting in a corner
  // region is still outside the box, and can only reach it through that
  // corner.
  const hx = ox + dx * enter
  const hy = oy + dy * enter
  const cornerX = hx < box.minX ? box.minX : hx > box.maxX ? box.maxX : undefined
  const cornerY = hy < box.minY ? box.minY : hy > box.maxY ? box.maxY : undefined
  if (cornerX !== undefined && cornerY !== undefined) {
    const t = rayCircle(ox, oy, dx, dy, cornerX, cornerY, radius)
    if (t === undefined || t >= bestTime) return -1
    const cx = ox + dx * t - cornerX
    const cy = oy + dy * t - cornerY
    const len = Ops.hypot(cx, cy) || 1
    hitOut.nx = cx / len
    hitOut.ny = cy / len
    return t
  }
  if (nx === 0 && ny === 0) return -1 // Started overlapping the box.
  hitOut.nx = nx
  hitOut.ny = ny
  return enter
}

/**
 * First contact of a circle of `radius` at `origin` moving by `delta` with
 * `box`, or `undefined`. Contact is computed against the box expanded by the
 * radius with rounded corners (the exact Minkowski sum), so sliding around
 * corners is smooth. A circle that starts exactly touching a face and moves
 * into it hits at time 0. A circle that starts overlapping the box is not
 * reported; resolve it with `pushOut` first.
 *
 * @category Queries
 */
export const sweepCircleBox = (origin: Vec2, delta: Vec2, radius: number, box: Box2): Hit | undefined => {
  const time = sweepBoxScalar(origin.x, origin.y, delta.x, delta.y, radius, box, Infinity)
  return time < 0 ? undefined : { time, nx: hitOut.nx, ny: hitOut.ny }
}

/** Scalar core of {@link sweepCircleSegment}: returns contact time in [0, 1] with normal in `hitOut`, or `-1`. */
const sweepSegmentScalar = (
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  radius: number,
  segment: Segment2,
  bestTime: number
): number => {
  const ax = segment.ax
  const ay = segment.ay
  const ex = segment.bx - ax
  const ey = segment.by - ay
  const lengthSquared = ex * ex + ey * ey
  if (lengthSquared > 1e-12) {
    // The flat side facing the circle, `radius` away from the segment's line.
    const length = Math.sqrt(lengthSquared)
    let nx = -ey / length
    let ny = ex / length
    let side = (ox - ax) * nx + (oy - ay) * ny
    if (side < 0) {
      nx = -nx
      ny = -ny
      side = -side
    }
    if (side < radius) {
      // Beside the line: overlapping when level with the segment, otherwise
      // only its ends are in the way.
      const along = ((ox - ax) * ex + (oy - ay) * ey) / lengthSquared
      if (along >= 0 && along <= 1) return -1
    } else {
      const into = dx * nx + dy * ny
      if (into < 0) {
        // `0 +` turns a -0 (touching at the start) into 0.
        const time = 0 + (radius - side) / into
        if (time <= 1 && time < bestTime) {
          const along = ((ox + dx * time - ax) * ex + (oy + dy * time - ay) * ey) / lengthSquared
          // The thickened segment is convex, so entering through its flat side is the first contact.
          if (along >= 0 && along <= 1) {
            hitOut.nx = nx
            hitOut.ny = ny
            return time
          }
        }
      }
    }
  }
  const atA = rayCircle(ox, oy, dx, dy, ax, ay, radius)
  const atB = lengthSquared > 1e-12 ? rayCircle(ox, oy, dx, dy, segment.bx, segment.by, radius) : undefined
  let fromA: boolean
  let time: number
  if (atA !== undefined && (atB === undefined || atA <= atB)) {
    fromA = true
    time = atA
  } else if (atB !== undefined) {
    fromA = false
    time = atB
  } else {
    return -1
  }
  if (time >= bestTime) return -1
  const cx = ox + dx * time - (fromA ? ax : segment.bx)
  const cy = oy + dy * time - (fromA ? ay : segment.by)
  const length = Ops.hypot(cx, cy) || 1
  hitOut.nx = cx / length
  hitOut.ny = cy / length
  return time
}

/**
 * First contact of a circle of `radius` at `origin` moving by `delta` with
 * `segment`, or `undefined`. Contact is computed against the segment
 * thickened by the radius with round ends (the exact Minkowski sum), so the
 * circle slides along it and around its ends. A circle that starts exactly
 * touching it and moves into it hits at time 0. A circle that starts
 * overlapping the segment is not reported; resolve it with `pushOut` first.
 *
 * @category Queries
 */
export const sweepCircleSegment = (origin: Vec2, delta: Vec2, radius: number, segment: Segment2): Hit | undefined => {
  const time = sweepSegmentScalar(origin.x, origin.y, delta.x, delta.y, radius, segment, Infinity)
  return time < 0 ? undefined : { time, nx: hitOut.nx, ny: hitOut.ny }
}

/**
 * First contact of a moving circle with any of `walls`, or `undefined`.
 *
 * With a `radius` of 0 the circle is a point and the sweep is a segment, so
 * this is also line of sight: `undefined` means nothing blocks the line from
 * `origin` to `origin + delta`. A box that already holds `origin` is not
 * reported, so an eye inside a wall sees out of it.
 *
 * @example
 * ```ts
 * declare const eye: Vec2.Vec2, target: Vec2.Vec2
 * declare const walls: ReadonlyArray<Box2.Box2>
 * // ---cut---
 * const sees = Collide2.sweepCircle(eye, Vec2.subtract(target, eye), 0, { boxes: walls }) === undefined
 * ```
 *
 * @category Queries
 */
export const sweepCircle = (origin: Vec2, delta: Vec2, radius: number, walls: Walls): Hit | undefined => {
  const ox = origin.x
  const oy = origin.y
  const dx = delta.x
  const dy = delta.y
  const ex = ox + dx
  const ey = oy + dy
  const minX = (ox < ex ? ox : ex) - radius
  const maxX = (ox > ex ? ox : ex) + radius
  const minY = (oy < ey ? oy : ey) - radius
  const maxY = (oy > ey ? oy : ey) + radius
  let bestTime = Infinity
  let bestNx = 0
  let bestNy = 0
  const boxes = walls.boxes ?? noBoxes
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i]!
    if (box.minX > maxX || box.maxX < minX || box.minY > maxY || box.maxY < minY) continue
    const time = sweepBoxScalar(ox, oy, dx, dy, radius, box, bestTime)
    if (time >= 0) {
      bestTime = time
      bestNx = hitOut.nx
      bestNy = hitOut.ny
    }
  }
  const segments = walls.segments ?? noSegments
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!
    const ax = segment.ax
    const bx = segment.bx
    if (ax <= bx ? (ax > maxX || bx < minX) : (bx > maxX || ax < minX)) continue
    const ay = segment.ay
    const by = segment.by
    if (ay <= by ? (ay > maxY || by < minY) : (by > maxY || ay < minY)) continue
    const time = sweepSegmentScalar(ox, oy, dx, dy, radius, segment, bestTime)
    if (time >= 0) {
      bestTime = time
      bestNx = hitOut.nx
      bestNy = hitOut.ny
    }
  }
  return bestTime === Infinity ? undefined : { time: bestTime, nx: bestNx, ny: bestNy }
}

/**
 * First time in [0, 1] at which a circle of `radius` moving from `origin` by
 * `delta` touches a circle of `targetRadius` at `target`, or `undefined`. A
 * circle that starts overlapping touches at time 0.
 *
 * @category Queries
 */
export const sweepCircleCircle = (
  origin: Vec2,
  delta: Vec2,
  radius: number,
  target: Vec2,
  targetRadius: number
): number | undefined => {
  const r = radius + targetRadius
  const dx = origin.x - target.x
  const dy = origin.y - target.y
  if (dx * dx + dy * dy <= r * r) return 0
  return rayCircle(origin.x, origin.y, delta.x, delta.y, target.x, target.y, r)
}

/**
 * Whether a circle of `radius` at `center` overlaps (or touches) a circle of
 * `otherRadius` at `other`, without a square root. Touching counts, as in
 * `Box2.overlapsCircle` and `Segment2.overlapsCircle`. For a pickup or a hit
 * between bodies that have already moved; when one moves fast enough to pass
 * through the other in one step, use {@link sweepCircleCircle}.
 *
 * @category Queries
 */
export const overlapsCircleCircle = (center: Vec2, radius: number, other: Vec2, otherRadius: number): boolean => {
  const r = radius + otherRadius
  const dx = center.x - other.x
  const dy = center.y - other.y
  return dx * dx + dy * dy <= r * r
}

// How far into a wall still counts as touching it: rounding, not overlap.
const hair = 1e-9

// The way out of a wall that `boxDepth` and `segmentDepth` found, read right
// after the call: module state, so testing every wall on every step
// allocates nothing.
const wayOut = { x: 0, y: 0 }

/**
 * How far a circle of `radius` at (`x`, `y`) is inside `box` (0 when it does
 * not overlap it), with the unit way out in `wayOut`. A center inside the box
 * leaves through the nearest side.
 */
const boxDepth = (x: number, y: number, radius: number, box: Box2): number => {
  const closestX = x < box.minX ? box.minX : x > box.maxX ? box.maxX : x
  const closestY = y < box.minY ? box.minY : y > box.maxY ? box.maxY : y
  const dx = x - closestX
  const dy = y - closestY
  const distanceSquared = dx * dx + dy * dy
  if (distanceSquared >= radius * radius) return 0
  if (distanceSquared > 1e-12) {
    const distance = Math.sqrt(distanceSquared)
    wayOut.x = dx / distance
    wayOut.y = dy / distance
    return radius - distance
  }
  const left = x - box.minX
  const right = box.maxX - x
  const top = y - box.minY
  const bottom = box.maxY - y
  const nearest = Math.min(left, right, top, bottom)
  wayOut.x = nearest === left ? -1 : nearest === right ? 1 : 0
  wayOut.y = wayOut.x !== 0 ? 0 : nearest === top ? -1 : 1
  return radius + nearest
}

/**
 * How far a circle of `radius` at (`x`, `y`) is inside `segment` (0 when it
 * does not overlap it), with the unit way out in `wayOut`. A center on the
 * segment leaves along its left normal, one on a round post along +x.
 */
const segmentDepth = (x: number, y: number, radius: number, segment: Segment2): number => {
  const ax = segment.ax
  const ay = segment.ay
  const ex = segment.bx - ax
  const ey = segment.by - ay
  const lengthSquared = ex * ex + ey * ey
  let along = 0
  if (lengthSquared > 1e-12) {
    const raw = ((x - ax) * ex + (y - ay) * ey) / lengthSquared
    along = raw < 0 ? 0 : raw > 1 ? 1 : raw
  }
  const dx = x - (ax + ex * along)
  const dy = y - (ay + ey * along)
  const distanceSquared = dx * dx + dy * dy
  if (distanceSquared >= radius * radius) return 0
  if (distanceSquared > 1e-12) {
    const distance = Math.sqrt(distanceSquared)
    wayOut.x = dx / distance
    wayOut.y = dy / distance
    return radius - distance
  }
  if (lengthSquared > 1e-12) {
    const length = Math.sqrt(lengthSquared)
    wayOut.x = -ey / length
    wayOut.y = ex / length
  } else {
    wayOut.x = 1
    wayOut.y = 0
  }
  return radius
}

/** Whether a circle of `radius` at (`x`, `y`) overlaps none of the walls (touching is clear). */
const clear = (x: number, y: number, radius: number, boxes: ReadonlyArray<Box2>, segments: ReadonlyArray<Segment2>): boolean => {
  const minX = x - radius
  const maxX = x + radius
  const minY = y - radius
  const maxY = y + radius
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i]!
    if (box.minX >= maxX || box.maxX <= minX || box.minY >= maxY || box.maxY <= minY) continue
    if (boxDepth(x, y, radius, box) > hair) return false
  }
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!
    const ax = segment.ax
    const bx = segment.bx
    if (ax <= bx ? (ax >= maxX || bx <= minX) : (bx >= maxX || ax <= minX)) continue
    const ay = segment.ay
    const by = segment.by
    if (ay <= by ? (ay >= maxY || by <= minY) : (by >= maxY || ay <= minY)) continue
    if (segmentDepth(x, y, radius, segment) > hair) return false
  }
  return true
}

/**
 * How far a circle of `radius` whose center is inside `box` must go to leave
 * it, through the nearest side where it then overlaps none of the walls (the
 * nearest side when none has room), with the way out in `wayOut`.
 */
const exitBox = (x: number, y: number, radius: number, box: Box2, boxes: ReadonlyArray<Box2>, segments: ReadonlyArray<Segment2>, skin: number): number => {
  let nearest = Infinity
  let nx = 0
  let ny = 0
  let room = false
  for (let side = 0; side < 4; side++) {
    const distance = side === 0 ? x - box.minX : side === 1 ? box.maxX - x : side === 2 ? y - box.minY : box.maxY - y
    const sx = side === 0 ? -1 : side === 1 ? 1 : 0
    const sy = side === 2 ? -1 : side === 3 ? 1 : 0
    const open = clear(x + sx * (distance + radius + skin), y + sy * (distance + radius + skin), radius, boxes, segments)
    if ((open && !room) || (open === room && distance < nearest)) {
      nearest = distance
      nx = sx
      ny = sy
      room = open
    }
  }
  wayOut.x = nx
  wayOut.y = ny
  return radius + nearest
}

/** Pushes the circle at `at` out of the walls in place: {@link pushOut} without allocating. */
const separate = (at: { x: number; y: number }, radius: number, boxes: ReadonlyArray<Box2>, segments: ReadonlyArray<Segment2>, skin: number): void => {
  const boxCount = boxes.length
  const segCount = segments.length
  for (let pass = 0; pass < 8; pass++) {
    // The deepest wall the circle is in: the one to leave first.
    const x = at.x
    const y = at.y
    const minX = x - radius
    const maxX = x + radius
    const minY = y - radius
    const maxY = y + radius
    let depth = hair
    let nx = 0
    let ny = 0
    let deepest: Box2 | Segment2 | undefined
    let inside: Box2 | undefined
    for (let i = 0; i < boxCount; i++) {
      const box = boxes[i]!
      if (box.minX >= maxX || box.maxX <= minX || box.minY >= maxY || box.maxY <= minY) continue
      const found = boxDepth(x, y, radius, box)
      if (found <= depth) continue
      depth = found
      nx = wayOut.x
      ny = wayOut.y
      deepest = box
      // Only a center inside the box is a radius or more deep.
      inside = found >= radius ? box : undefined
    }
    for (let i = 0; i < segCount; i++) {
      const segment = segments[i]!
      const ax = segment.ax
      const bx = segment.bx
      if (ax <= bx ? (ax >= maxX || bx <= minX) : (bx >= maxX || ax <= minX)) continue
      const ay = segment.ay
      const by = segment.by
      if (ay <= by ? (ay >= maxY || by <= minY) : (by >= maxY || ay <= minY)) continue
      const found = segmentDepth(x, y, radius, segment)
      if (found <= depth) continue
      depth = found
      nx = wayOut.x
      ny = wayOut.y
      deepest = segment
      inside = undefined
    }
    if (deepest === undefined) return
    if (inside !== undefined) {
      depth = exitBox(x, y, radius, inside, boxes, segments, skin)
      nx = wayOut.x
      ny = wayOut.y
    }
    // The wall that way out pushes deepest into, facing back across an
    // acute corner: leaving one of the two alone pushes into the other, so
    // leave both at once. Each wall is measured from the start, so the side
    // the circle is on stays the side it leaves to.
    const out = depth + skin
    const reach = radius + out
    const rMinX = x - reach
    const rMaxX = x + reach
    const rMinY = y - reach
    const rMaxY = y + reach
    let landing = hair
    let across = 0
    let fx = 0
    let fy = 0
    for (let i = 0; i < boxCount; i++) {
      const box = boxes[i]!
      if (box === deepest || box.minX >= rMaxX || box.maxX <= rMinX || box.minY >= rMaxY || box.maxY <= rMinY) continue
      // How deep it is now (below 0: that far clear), and once pushed.
      const now = boxDepth(x, y, reach, box) - out
      if (now <= -out) continue
      const facing = wayOut.x * nx + wayOut.y * ny
      if (facing >= 0 || now - out * facing <= landing) continue
      landing = now - out * facing
      across = now + skin
      fx = wayOut.x
      fy = wayOut.y
    }
    for (let i = 0; i < segCount; i++) {
      const segment = segments[i]!
      if (segment === deepest) continue
      const ax = segment.ax
      const bx = segment.bx
      if (ax <= bx ? (ax >= rMaxX || bx <= rMinX) : (bx >= rMaxX || ax <= rMinX)) continue
      const ay = segment.ay
      const by = segment.by
      if (ay <= by ? (ay >= rMaxY || by <= rMinY) : (by >= rMaxY || ay <= rMinY)) continue
      const now = segmentDepth(x, y, reach, segment) - out
      if (now <= -out) continue
      const facing = wayOut.x * nx + wayOut.y * ny
      if (facing >= 0 || now - out * facing <= landing) continue
      landing = now - out * facing
      across = now + skin
      fx = wayOut.x
      fy = wayOut.y
    }
    // Walls face to face (a gap narrower than the circle) have no corner to leave by.
    const det = nx * fy - ny * fx
    if (landing > hair && Math.abs(det) > 1e-6) {
      at.x += (out * fy - across * ny) / det
      at.y += (across * nx - out * fx) / det
    } else {
      at.x += nx * out
      at.y += ny * out
    }
  }
}

/**
 * Pushes a circle out of every wall it overlaps, the deepest first, leaving
 * `skin` between it and each wall, and returns the corrected center. The two
 * walls of an acute corner are left at once, since leaving one alone pushes
 * into the other. Only walls with no room between them (a gap narrower than
 * the circle) can leave it overlapping. A center inside a box leaves through
 * the nearest side with room; a center exactly on a segment leaves along the
 * segment's left normal.
 *
 * @category Movement
 */
export const pushOut = (center: Vec2, radius: number, walls: Walls, skin: number = defaultSkin): Vec2 => {
  const corrected = { x: center.x, y: center.y }
  separate(corrected, radius, walls.boxes ?? noBoxes, walls.segments ?? noSegments, skin)
  return corrected
}

/**
 * Moves a circle by `delta`, stopping at walls and sliding along them (up to
 * four contacts per call). The whole path is swept, so no displacement can
 * tunnel through a wall: a circle that starts outside every wall ends outside
 * every wall, also where walls close in on it (an acute corner, a gap
 * narrower than it), stopping there when nothing is left to slide along. A
 * circle that starts inside a wall is pushed out first. A circle meeting a
 * box's corner or a segment's end dead-on goes around it rather than stopping
 * against it.
 *
 * `blocked` says the move touched a wall, not which one, nor whether the
 * circle stands on one now (a circle resting on a floor and not moving into
 * it touches nothing). For a grounded or wall check, probe from the returned
 * position with `sweepCircle` a little farther than `skin`, and read the
 * hit's normal.
 *
 * @example
 * ```ts
 * declare const position: Vec2.Vec2, velocity: Vec2.Vec2
 * declare const radius: number, dt: number
 * declare const ledges: ReadonlyArray<Box2.Box2>
 * // ---cut---
 * // Fall, then look for a floor just under the moved circle (y points down).
 * const moved = Collide2.moveCircle(position, Vec2.scale(velocity, dt), radius, { boxes: ledges })
 * const below = Collide2.sweepCircle(moved.position, { x: 0, y: 2 * Collide2.defaultSkin }, radius, { boxes: ledges })
 * const grounded = below !== undefined && below.ny < -0.5
 * ```
 *
 * @example
 * ```ts
 * declare const position: Vec2.Vec2, delta: Vec2.Vec2
 * declare const radius: number
 * declare const nearbyWalls: ReadonlyArray<Segment2.Segment2>
 * // ---cut---
 * // A map traced from survey data: every wall is a segment.
 * const moved = Collide2.moveCircle(position, delta, radius, { segments: nearbyWalls })
 * ```
 *
 * @category Movement
 */
export const moveCircle = (start: Vec2, delta: Vec2, radius: number, walls: Walls, skin: number = defaultSkin): MoveResult => {
  const boxes = walls.boxes ?? noBoxes
  const segments = walls.segments ?? noSegments
  const boxCount = boxes.length
  const segCount = segments.length
  // The circle's place is mutated in place by `separate` and updated as it
  // slides, so a move allocates only its result.
  const position = { x: start.x, y: start.y }
  separate(position, radius, boxes, segments, skin)
  let px = position.x
  let py = position.y
  let dx = delta.x
  let dy = delta.y
  // Within a hair of a wall counts as touching it, so a circle left
  // touching cannot slip in where the sweeps round the other way.
  const touching = radius + hair
  let blocked = false
  for (let iteration = 0; iteration < 4; iteration++) {
    if (dx * dx + dy * dy < 1e-12) break
    // The first contact: when, its normal, and whether it is round (a box's
    // corner or a segment's end) rather than a flat side.
    let time = Infinity
    let nx = 0
    let ny = 0
    let round = false
    // The bounds of the swept circle: a wall outside them is not in the way.
    const ex = px + dx
    const ey = py + dy
    const minX = (px < ex ? px : ex) - touching
    const minY = (py < ey ? py : ey) - touching
    const maxX = (px > ex ? px : ex) + touching
    const maxY = (py > ey ? py : ey) + touching
    // A wall the circle touches or is already inside (by a rounding error,
    // or a push out with no room) may not be reported by the sweeps, so test
    // it first: moving into it is a contact now, moving out of it is free.
    for (let i = 0; i < boxCount; i++) {
      const box = boxes[i]!
      if (box.minX > maxX || box.maxX < minX || box.minY > maxY || box.maxY < minY) continue
      if (boxDepth(px, py, touching, box) > 0) {
        if (time === 0 || dx * wayOut.x + dy * wayOut.y >= 0) continue
        time = 0
        nx = wayOut.x
        ny = wayOut.y
      } else {
        const hitTime = sweepBoxScalar(px, py, dx, dy, radius, box, time)
        if (hitTime < 0) continue
        time = hitTime
        nx = hitOut.nx
        ny = hitOut.ny
      }
      round = nx !== 0 && ny !== 0
    }
    for (let i = 0; i < segCount; i++) {
      const segment = segments[i]!
      const ax = segment.ax
      const bx = segment.bx
      if (ax <= bx ? (ax > maxX || bx < minX) : (bx > maxX || ax < minX)) continue
      const ay = segment.ay
      const by = segment.by
      if (ay <= by ? (ay > maxY || by < minY) : (by > maxY || ay < minY)) continue
      if (segmentDepth(px, py, touching, segment) > 0) {
        if (time === 0 || dx * wayOut.x + dy * wayOut.y >= 0) continue
        time = 0
        nx = wayOut.x
        ny = wayOut.y
      } else {
        const hitTime = sweepSegmentScalar(px, py, dx, dy, radius, segment, time)
        if (hitTime < 0) continue
        time = hitTime
        nx = hitOut.nx
        ny = hitOut.ny
      }
      const sex = bx - ax
      const sey = by - ay
      const lengthSquared = sex * sex + sey * sey
      const along = nx * sex + ny * sey
      // A flat side's normal is perpendicular to the segment.
      round = lengthSquared < 1e-12 || along * along > 1e-18 * lengthSquared
    }
    if (time === Infinity) {
      px += dx
      py += dy
      break
    }
    blocked = true
    px += dx * time
    py += dy * time
    // Keep `skin` off the wall, unless that would put the circle inside
    // another one (in a corner or a gap narrower than it): then stay touching.
    if (clear(px + nx * skin, py + ny * skin, radius, boxes, segments)) {
      px += nx * skin
      py += ny * skin
    }
    // Slide: keep the remaining movement tangent to the contact.
    const remaining = 1 - time
    let rx = dx * remaining
    let ry = dy * remaining
    const into = rx * nx + ry * ny
    if (into < 0) {
      rx -= into * nx
      ry -= into * ny
      // Dead-on into a rounded corner or end (as an exact diagonal meets an
      // axis-aligned box) nothing is left to slide along: go around it
      // instead of stopping against it.
      if (round && rx * rx + ry * ry < 1e-12 * into * into) {
        const side = rx * -ny + ry * nx < 0 ? -1 : 1
        rx = -ny * -into * side
        ry = nx * -into * side
      }
    }
    dx = rx
    dy = ry
  }
  position.x = px
  position.y = py
  return { position, blocked }
}
