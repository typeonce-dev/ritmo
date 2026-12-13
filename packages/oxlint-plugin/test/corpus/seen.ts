/**
 * Not a rule for games: a plugin the corpus test loads next to the real one,
 * to count what the shared analysis of batches recognises in the repository.
 * A rule that reports nothing over the corpus proves nothing unless the
 * analysis under it saw the `each()` calls, loops, and column accesses there.
 */
import { definePlugin, defineRule } from "@oxlint/plugins"

import type * as Ast from "../../src/internal/ast.ts"
import type * as Batches from "../../src/internal/batches.ts"
import type * as System from "../../src/internal/system.ts"

// The analysis is internal to the package, which tests otherwise import by name. `oxlint` loads this file, not the
// tests, so it reaches the source by path when it runs.
const internal = (file: string): string => new URL(`../../src/internal/${file}`, import.meta.url).href
const { propertyName }: typeof Ast = await import(internal("ast.ts"))
const { batchesOf }: typeof Batches = await import(internal("batches.ts"))
const { unwrap }: typeof System = await import(internal("system.ts"))

const seen = defineRule({
  meta: { type: "suggestion", messages: { seen: "{{what}}" }, schema: [] },
  create(context) {
    const batches = batchesOf(context)
    if (!batches.active) return {}
    return {
      CallExpression(node) {
        if (node.callee.type !== "MemberExpression" || propertyName(node.callee) !== "each" || node.arguments.length !== 0) return
        // `each()` of a query, and of anything else (`grid.each()`, `it.each(...)` has arguments and is not counted).
        context.report({ node, messageId: "seen", data: { what: batches.isEach(node) ? "each" : "other-each" } })
      },
      ForStatement(node) {
        const loop = batches.loopOf(node)
        if (loop?.count !== undefined) context.report({ node, messageId: "seen", data: { what: "count-loop" } })
      },
      MemberExpression(node) {
        const role = batches.resolve(node)?.role
        if (role === "batchesLength") context.report({ node, messageId: "seen", data: { what: "batches-length" } })
        if (!node.computed || unwrap(node.property).type !== "Identifier" || batches.resolve(node.object)?.role !== "column") return
        const parent = node.parent
        const write = parent.type === "AssignmentExpression" && parent.left === node
        context.report({ node, messageId: "seen", data: { what: write ? "column-write" : "column-read" } })
      }
    }
  }
})

export default definePlugin({ meta: { name: "corpus" }, rules: { seen } })
