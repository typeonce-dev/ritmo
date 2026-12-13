import { defineRule } from "@oxlint/plugins"
import type { ESTree, Variable } from "@oxlint/plugins"

import { docsUrl, propertyName } from "../internal/ast.ts"
import { batchesOf } from "../internal/batches.ts"
import type { Batch, IndexLoop } from "../internal/batches.ts"
import { inside, unwrap } from "../internal/system.ts"

/** Methods of a batch column that take a row first (an entity state's slot, and `at`). */
const rowMethods = new Set(["get", "set", "setRaw", "transition", "update", "at"])
const comparisons = new Set(["<", "<=", ">", ">=", "===", "!==", "==", "!="])
const identities = new Set(["===", "!==", "==", "!="])

/** A column read or written at a loop's index: `col[i]`, `slot.transition(i, ...)`. */
interface Access {
  readonly node: ESTree.Node
  readonly batch: Batch
}

/** Whether the code at `node` runs on every pass of `body`, as far as its shape shows. */
const onEveryPass = (node: ESTree.Node, body: ESTree.Node): boolean => {
  for (let current = node; current !== body;) {
    const parent = current.parent
    if (parent === null) return false
    switch (parent.type) {
      case "IfStatement":
      case "ConditionalExpression":
      case "WhileStatement":
        if (parent.test !== current) return false
        break
      case "SwitchStatement":
        if (parent.discriminant !== current) return false
        break
      case "LogicalExpression":
        if (parent.left !== current) return false
        break
      case "AssignmentExpression":
        if ((parent.operator === "&&=" || parent.operator === "||=" || parent.operator === "??=") && parent.right === current) return false
        break
      case "ForStatement":
        if (parent.init !== current) return false
        break
      case "ForInStatement":
      case "ForOfStatement":
        if (parent.right !== current) return false
        break
      case "TryStatement":
        if (parent.block !== current && parent.finalizer !== current) return false
        break
      case "ChainExpression":
      case "SwitchCase":
      case "CatchClause":
      case "ArrowFunctionExpression":
      case "FunctionExpression":
      case "FunctionDeclaration":
      case "ClassBody":
      case "PropertyDefinition":
      case "MethodDefinition":
        return false
      default:
        break
    }
    current = parent
  }
  return true
}

/**
 * The rows of a batch are `0` to `count - 1`. A column is as long as its
 * chunk, so a row past `count` reads without an error: a removed entity's old
 * value, or nothing. And a row of one batch is another entity, or no entity,
 * in a different batch.
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Index a batch's columns with rows below its own count.",
      url: docsUrl("no-row-index-past-count")
    },
    messages: {
      inclusive:
        "`{{index}} <= {{count}}` runs one row past the batch: at `{{index}} === {{count}}`, `{{access}}` is no entity's row (it holds a removed entity's old value, or nothing), and nothing throws. The rows of a batch are `0` to `count - 1`: test `{{index}} < {{count}}`.",
      fromCount:
        "`{{index}}` starts at `{{count}}`, one row past the batch: there `{{access}}` is no entity's row (it holds a removed entity's old value, or nothing), and nothing throws. The rows of a batch are `0` to `count - 1`: start at `{{count}} - 1`.",
      otherBatch:
        "`{{access}}` reads one batch at a row of another: `{{index}}` counts the rows of a different batch (up to `{{count}}`), and that row here is another entity, or none. Index each batch's columns with the loop over that batch's own `count`."
    },
    schema: []
  },
  create(context) {
    const batches = batchesOf(context)
    if (!batches.active) return {}
    const { resolve, variableOf, loopOf } = batches
    const text = (node: ESTree.Node): string => context.sourceCode.getText(node)
    /** Loops whose index a batch's `count` bounds. */
    const loops: Array<IndexLoop & { readonly count: NonNullable<IndexLoop["count"]> }> = []
    const exits: Array<ESTree.Node> = []
    /** Pairs of batches the code compares (`a === b`): they may be one batch. */
    const compared: Array<readonly [ESTree.Node, ESTree.Node]> = []

    /** The column access `identifier` is the row of: `col[i]`, `slot.transition(i, ...)`. */
    const accessOf = (identifier: ESTree.Node): Access | undefined => {
      const parent = identifier.parent
      if (parent?.type === "MemberExpression") {
        const column = parent.computed && parent.property === identifier ? resolve(parent.object) : undefined
        return column?.role === "column" ? { node: parent, batch: column.batch } : undefined
      }
      if (parent?.type !== "CallExpression" || parent.arguments[0] !== identifier || parent.callee.type !== "MemberExpression") return undefined
      if (!rowMethods.has(propertyName(parent.callee) ?? "")) return undefined
      const column = resolve(parent.callee.object)
      return column?.role === "column" ? { node: parent, batch: column.batch } : undefined
    }

    /** Whether a condition compares the loop's index itself: `j < a.count`, `i === count || ...`. */
    const testsIndex = (test: ESTree.Node, index: Variable): boolean => {
      const node = unwrap(test)
      if (node.type === "LogicalExpression") return testsIndex(node.left, index) || testsIndex(node.right, index)
      if (node.type === "UnaryExpression") return node.operator === "!" && testsIndex(node.argument, index)
      if (node.type !== "BinaryExpression" || !comparisons.has(node.operator)) return false
      return [node.left, node.right].some((side) => variableOf(unwrap(side)) === index)
    }

    /** Whether the code checks the index before it gets to `node`: in a condition around it, or one that leaves the pass earlier. */
    const isGuarded = (node: ESTree.Node, loop: IndexLoop): boolean => {
      const body = loop.statement.body
      const guards = (from: ESTree.Node): boolean => {
        for (let current = from; current !== body;) {
          const parent = current.parent
          if (parent === null) return false
          if ((parent.type === "IfStatement" || parent.type === "ConditionalExpression") && parent.test !== current && testsIndex(parent.test, loop.variable)) return true
          if (parent.type === "LogicalExpression" && parent.right === current && testsIndex(parent.left, loop.variable)) return true
          current = parent
        }
        return false
      }
      return guards(node) || exits.some((exit) => inside(exit, body) && exit.range[0] < node.range[0] && guards(exit))
    }

    return {
      ForStatement(node) {
        const loop = loopOf(node)
        if (loop?.count !== undefined) loops.push({ ...loop, count: loop.count })
      },
      BreakStatement(node) {
        exits.push(node)
      },
      ContinueStatement(node) {
        exits.push(node)
      },
      ReturnStatement(node) {
        exits.push(node)
      },
      ThrowStatement(node) {
        exits.push(node)
      },
      BinaryExpression(node) {
        if (!identities.has(node.operator) || node.left.type !== "Identifier" || node.right.type !== "Identifier") return
        const left = resolve(node.left)
        const right = resolve(node.right)
        if (left?.role === "batch" && right?.role === "batch") compared.push([left.id, right.id])
      },
      "Program:exit"() {
        for (const loop of loops) {
          const { count } = loop
          const body = loop.statement.body
          // A body that moves the index itself: nothing is known about the rows it reads.
          if (loop.variable.references.some((reference) => reference.isWrite() && inside(reference.identifier, body))) continue
          const accesses = loop.variable.references.flatMap((reference) => {
            const access = inside(reference.identifier, body) ? accessOf(reference.identifier) : undefined
            return access === undefined ? [] : [access]
          })

          // The index gets to `count` itself: `i <= count`, or `i = count` counting down.
          if (count.whole && (loop.direction === "down" || loop.operator === "<=")) {
            const past = accesses.find((access) =>
              access.batch.id === count.batch.id && onEveryPass(access.node, body) &&
              !exits.some((exit) => inside(exit, body) && exit.range[0] < access.node.range[0]))
            if (past !== undefined) {
              context.report({
                node: loop.direction === "up" ? loop.statement.test ?? loop.statement : loop.statement.init ?? loop.statement,
                messageId: loop.direction === "up" ? "inclusive" : "fromCount",
                data: { index: loop.name, count: text(count.node), access: text(past.node) }
              })
            }
          }

          // A column of another batch at this loop's index, inside a loop over the rows of that other batch.
          for (const access of accesses) {
            const other = access.batch
            // `batches[k]` is a batch of its own each time it is written: which one is not known.
            if (other.id === count.batch.id || other.picked || count.batch.picked) continue
            if (!loops.some((around) => around !== loop && around.count.batch.id === other.id && inside(access.node, around.statement.body))) continue
            if (compared.some(([a, b]) => (a === other.id && b === count.batch.id) || (a === count.batch.id && b === other.id))) continue
            if (isGuarded(access.node, loop)) continue
            context.report({ node: access.node, messageId: "otherBatch", data: { access: text(access.node), index: loop.name, count: text(count.node) } })
          }
        }
      }
    }
  }
})
