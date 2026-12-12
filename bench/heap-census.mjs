// V8-only diagnostic in a child process. Run from the candidate checkout:
// node bench/heap-census.mjs . 1000000
// node bench/heap-census.mjs ../base 1000000
// The raw heap can contain private strings. Never write it to disk or
// print it. Identify objects using the public fixture's known shape,
// then count shallow bytes, following only specific storage edges.
// Unclassified allocations include code, loader, maps and other indexes.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { getHeapSnapshot } from "node:v8"

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [root = ".", size = "100000"] = process.argv.slice(2)
  const program = readFileSync("bench/memory.ts", "utf8") + `
    await (await import(${JSON.stringify(import.meta.url)})).census(n)
    adapter.verify(warmup + frames)
  `
  // Use the selected install for bare imports. Retain the adapter until
  // after capture. Its four columns must still pass every coordinate check.
  const result = execFileSync(process.execPath, [
    "--expose-gc", "--max-old-space-size=6144", "--import", "tsx",
    "--input-type=module-typescript", "-", size, "60", "ritmo-scaled-number", "0"
  ], { cwd: root, encoding: "utf8", input: program, env: { PATH: process.env.PATH } })
  const [memory, counts] = result.trim().split("\n").map(line => JSON.parse(line))
  assert.equal(counts.entities?.count, Number(size), JSON.stringify(counts))
  assert.equal(counts.pages?.count, Math.ceil(Number(size) / 256) * 4, JSON.stringify(counts))
  console.log(JSON.stringify({ root, memory, counts }))
}

export async function census(n) {
  const chunks = []
  for await (const chunk of getHeapSnapshot()) chunks.push(chunk)
  const { nodes, edges, strings, snapshot: { meta } } = JSON.parse(Buffer.concat(chunks).toString())
  const width = meta.node_fields.length
  const edgeWidth = meta.edge_fields.length
  assert.deepEqual(meta.node_fields.slice(0, 5), ["type", "name", "id", "self_size", "edge_count"])
  assert.deepEqual(meta.edge_fields, ["type", "name_or_index", "to_node"])
  const types = meta.node_types[0]
  const edgeTypes = meta.edge_types[0]
  const offsets = new Uint32Array(nodes.length / width + 1)
  for (let i = 0; i < nodes.length; i += width) {
    offsets[i / width + 1] = offsets[i / width] + nodes[i + 4] * edgeWidth
  }
  assert.equal(offsets.at(-1), edges.length)
  function target(node, name, type = "property") {
    for (let i = offsets[node / width]; i < offsets[node / width + 1]; i += edgeWidth) {
      if (edgeTypes[edges[i]] === type && strings[edges[i + 1]] === name) return edges[i + 2]
    }
    return undefined
  }
  const counts = {}
  const seen = new Uint8Array(nodes.length / width)
  function add(node, category) {
    if (node === undefined || seen[node / width]) return
    seen[node / width] = 1
    const group = counts[category] ??= { count: 0, bytes: 0 }
    group.count++
    group.bytes += nodes[node + 3]
  }
  function storage(node, category) {
    if (node === undefined || types[nodes[node]] !== "object") return
    add(node, category + "Headers")
    add(target(node, "elements", "internal"), category + "Elements")
    const buffer = target(node, "buffer", "internal")
    if (buffer !== undefined) {
      add(buffer, "bufferHeaders")
      add(target(buffer, "backing_store", "internal"), category + "Bytes")
    }
  }
  let slots = 0
  for (let i = 0; i < nodes.length; i += width) {
    if (types[nodes[i]] !== "object") continue
    const saved = target(i, "saved")
    if (saved !== undefined && strings[nodes[saved + 1]] === "Uint32Array" && target(i, "numbers") !== undefined) {
      add(i, "pages")
      slots += 256
      for (const key of ["values", "before", "numbers", "beforeNumbers", "saved", "changed", "added"]) {
        storage(target(i, key), key)
      }
    } else if (target(i, "componentDeps") !== undefined) {
      // Count only reachable members of these complete queries. V8 can
      // also keep an object-literal template with kind "EntityRef".
      const records = target(i, "records")
      if (records === undefined) continue
      storage(records, "queryRecords")
      for (let e = offsets[records / width]; e < offsets[records / width + 1]; e += edgeWidth) {
        if (edgeTypes[edges[e]] !== "element") continue
        const record = edges[e + 2]
        const kind = target(record, "kind")
        assert(kind !== undefined && strings[nodes[kind + 1]] === "EntityRef")
        add(record, "entities")
      }
    }
  }
  // Scaled transforms swap current and undo views. A buffer shared by
  // multiple views is attributed once to its first encountered category.
  counts.unoccupiedComponentSlots = slots - 4 * n
  console.log(JSON.stringify(counts))
}
