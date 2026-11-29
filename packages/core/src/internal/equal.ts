/**
 * Structural equality for plain data: primitives by `Object.is`, arrays and
 * plain objects by their entries. Other objects (class instances, maps,
 * sets) compare by reference. Used to decide whether a resource write
 * changed the value (`Game.System.changedResource`).
 */
export const sameValue = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    for (let index = 0; index < left.length; index++) {
      if (!sameValue(left[index], right[index])) return false
    }
    return true
  }
  if (Array.isArray(right) || !isPlain(left) || !isPlain(right)) return false
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  let leftCount = 0
  for (const key in leftRecord) {
    if (!Object.prototype.hasOwnProperty.call(leftRecord, key)) continue
    leftCount += 1
    if (!Object.prototype.hasOwnProperty.call(rightRecord, key) || !sameValue(leftRecord[key], rightRecord[key])) return false
  }
  let rightCount = 0
  for (const key in rightRecord) {
    if (Object.prototype.hasOwnProperty.call(rightRecord, key)) rightCount += 1
  }
  return leftCount === rightCount
}

const isPlain = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value) as object | null
  return prototype === null || prototype === Object.prototype
}
