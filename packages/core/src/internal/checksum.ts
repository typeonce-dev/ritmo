/**
 * A canonical hash of plain data, for `runtime.checksum()`.
 *
 * The walk does not depend on how the data was built: object keys are
 * hashed in sorted order, so `{ x, y }` and `{ y, x }` hash the same, while
 * array, `Map`, and `Set` order counts. Every value is tagged with its type,
 * so `"1"` and `1` differ. The walk hashes what a JSON save writes, so a
 * world read back from a save or a replay file hashes the same as the one
 * that wrote it: `-0` hashes as `0`, an object key whose value is
 * `undefined` is skipped, and `undefined` in an array hashes as `null`.
 *
 * The hash is two 32-bit lanes (cyrb53's mixing), printed as 16 hex digits:
 * a fingerprint for spotting worlds that differ, not a cryptographic hash.
 */
interface Lanes {
  a: number
  b: number
}

const feed = (lanes: Lanes, text: string): void => {
  let a = lanes.a
  let b = lanes.b
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  lanes.a = a
  lanes.b = b
}

// Feed unsigned decimal text without constructing a prefixed string.
// Restrict the direct conversion to 32-bit integers. All other numbers,
// including non-finite values and exponent notation, use JS formatting.
const decimal = (lanes: Lanes, value: number): void => {
  if (value !== (value >>> 0)) return feed(lanes, String(value))
  if (value >= 10) decimal(lanes, Math.floor(value / 10))
  const code = 48 + value % 10
  lanes.a = Math.imul(lanes.a ^ code, 2654435761)
  lanes.b = Math.imul(lanes.b ^ code, 1597334677)
}

const text = (lanes: Lanes, value: string): void => {
  feed(lanes, "s")
  decimal(lanes, value.length)
  feed(lanes, ":")
  feed(lanes, value)
}

const walk = (lanes: Lanes, value: unknown): void => {
  switch (typeof value) {
    case "undefined":
      return feed(lanes, "u")
    case "boolean":
      return feed(lanes, value ? "t" : "f")
    case "number":
      feed(lanes, "d")
      decimal(lanes, value)
      return feed(lanes, ";")
    case "bigint":
      return feed(lanes, `b${String(value)};`)
    case "string":
      return text(lanes, value)
    case "object":
      if (value === null) return feed(lanes, "n")
      if (Array.isArray(value)) {
        feed(lanes, "[")
        for (const item of value) walk(lanes, item === undefined ? null : item)
        return feed(lanes, "]")
      }
      if (value instanceof Map) {
        feed(lanes, "M")
        for (const [key, item] of value) {
          walk(lanes, key)
          walk(lanes, item)
        }
        return feed(lanes, "]")
      }
      if (value instanceof Set) {
        feed(lanes, "S")
        for (const item of value) walk(lanes, item)
        return feed(lanes, "]")
      }
      feed(lanes, "{")
      const keys = Object.keys(value)
      // Most saved component objects already have canonical key order.
      for (let i = 1; i < keys.length; i++) {
        if (keys[i - 1]! > keys[i]!) {
          // Entity rows and many vectors have just two keys. Their only
          // inversion needs one exchange. Sort keys before reading any
          // value so accessors run in exactly the same canonical order.
          if (keys.length === 2) {
            const first = keys[0]!
            keys[0] = keys[1]!
            keys[1] = first
          } else {
            keys.sort()
          }
          break
        }
      }
      for (const key of keys) {
        const item = (value as Record<string, unknown>)[key]
        if (item === undefined) continue
        text(lanes, key)
        walk(lanes, item)
      }
      return feed(lanes, "}")
    default:
      // Functions and symbols have no saved form; their presence still counts.
      return feed(lanes, typeof value)
  }
}

/** The hash of `value`, as 16 hex digits. */
export const checksum = (value: unknown): string => {
  const lanes: Lanes = { a: 0xdeadbeef, b: 0x41c6ce57 }
  walk(lanes, value)
  const a = Math.imul(lanes.a ^ (lanes.a >>> 16), 2246822507) ^ Math.imul(lanes.b ^ (lanes.b >>> 13), 3266489909)
  const b = Math.imul(lanes.b ^ (lanes.b >>> 16), 2246822507) ^ Math.imul(lanes.a ^ (lanes.a >>> 13), 3266489909)
  return (b >>> 0).toString(16).padStart(8, "0") + (a >>> 0).toString(16).padStart(8, "0")
}
