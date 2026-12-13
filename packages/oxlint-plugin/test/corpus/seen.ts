/**
 * Not a rule for games: a plugin the corpus test loads next to the real one,
 * to count what the shared analysis of batches recognises in the repository,
 * and the shapes the rules judge (a loop that reaches `count`, `Infinity`, a
 * `_tag` beside a spread). A rule that reports nothing over the corpus proves
 * nothing unless the analysis under it saw those there.
 */
import { definePlugin, defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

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
    const say = (node: ESTree.Node, what: string): void => context.report({ node, messageId: "seen", data: { what } })
    return {
      // `Infinity`, `NaN`: what `no-infinity-in-simulation-data` judges.
      Identifier(node) {
        if ((node.name === "Infinity" || node.name === "NaN") && node.parent.type !== "MemberExpression") say(node, "non-finite")
      },
      // `{ ...value, _tag }`: what `no-state-spread` judges.
      ObjectExpression(node) {
        const tagged = node.properties.some((property) => property.type === "Property" && !property.computed && property.key.type === "Identifier" && property.key.name === "_tag")
        if (tagged && node.properties.some((property) => property.type === "SpreadElement")) say(node, "spread-tag")
      },
      CallExpression(node) {
        if (!batches.active) return
        if (node.callee.type !== "MemberExpression" || propertyName(node.callee) !== "each" || node.arguments.length !== 0) return
        // `each()` of a query, and of anything else (`grid.each()`, `it.each(...)` has arguments and is not counted).
        context.report({ node, messageId: "seen", data: { what: batches.isEach(node) ? "each" : "other-each" } })
      },
      ForStatement(node) {
        if (!batches.active) return
        const loop = batches.loopOf(node)
        if (loop?.count === undefined) return
        say(node, "count-loop")
        // A loop whose index gets to `count` itself: what `no-row-index-past-count` judges first.
        if (loop.count.whole && (loop.direction === "down" || loop.operator === "<=")) say(node, "loop-to-count")
      },
      MemberExpression(node) {
        if (!batches.active) return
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
