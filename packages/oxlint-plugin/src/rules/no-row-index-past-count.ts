import { defineRule } from "@oxlint/plugins"
import type { ESTree, Variable } from "@oxlint/plugins"

import { docsUrl, globalPath, propertyName } from "../internal/ast.ts"
import { batchesOf, numberOf } from "../internal/batches.ts"
import type { Batch, IndexLoop } from "../internal/batches.ts"
import { inside, isFunction, unwrap } from "../internal/system.ts"

/** Methods of a batch column that take a row first (an entity state's slot, and `at`). */
const rowMethods = new Set(["get", "set", "setRaw", "transition", "update", "at"])
const comparisons = new Set(["<", "<=", ">", ">=", "===", "!==", "==", "!="])
const arithmetic = new Set(["+", "-", "*", "/", "%", "**", "|", "&", "^", "<<", ">>", ">>>"])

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
    /** Every comparison of the file, as its two sides: `a === b`, `ka < kb`, `Object.is(a, b)`. */
    const compared: Array<{ readonly node: ESTree.Node; readonly left: ESTree.Node; readonly right: ESTree.Node }> = []

    /** The parts of `raw` that arithmetic joins: `i` and `1` of `i + 1`. */
    const terms = (raw: ESTree.Node, found: Array<ESTree.Node> = []): Array<ESTree.Node> => {
      const node = unwrap(raw)
      if (node.type === "BinaryExpression" && arithmetic.has(node.operator)) {
        terms(node.left, found)
        terms(node.right, found)
      } else if (node.type === "UnaryExpression") terms(node.argument, found)
      else found.push(node)
      return found
    }

    /**
     * The batches one side of a comparison speaks of, by `id`: the batch
     * itself (`a`), a member of it (`a.count`, `a.entities`, `a.position.x`),
     * or its place among the batches (`ka` of `[ka, a]`), alone or in
     * arithmetic. A fixed row of a column (`a.entities[0]`) names its batch
     * too; a value read from a row of a loop (`a.hp[i]`) is of an entity, not
     * of the batch.
     */
    const batchesIn = (side: ESTree.Node): ReadonlyArray<ESTree.Node> =>
      terms(side).flatMap((term) => {
        // `a.entities[0]`: a fixed row names its batch, as `a.entities` does.
        const fixed = term.type === "MemberExpression" && term.computed && numberOf(term.property) !== undefined
        const role = resolve(fixed ? term.object : term)
        if (role === undefined) return []
        if (role.role === "batch") return [role.id]
        if (role.role === "batchIndex") return [role.of]
        return role.role === "count" || role.role === "column" || role.role === "columnLength" ? [role.batch.id] : []
      })

    /** The outermost function around `node`, or the file. */
    const outermost = (node: ESTree.Node): ESTree.Node => {
      let found = node
      for (let current: ESTree.Node | null = node; current !== null; current = current.parent) {
        if (isFunction(current) || current.type === "Program") found = current
      }
      return found
    }

    /**
     * Whether the code around `at` compares the two batches, their members,
     * or their places among the batches (`a === b`, `ka !== kb`,
     * `a.entities !== b.entities`, `b.count > a.count`, `Object.is(a, b)`):
     * it knows something of how they relate that the rule does not, such as
     * that they are one batch, or that one has no more rows than the other.
     */
    const relates = (one: ESTree.Node, other: ESTree.Node, at: ESTree.Node): boolean => {
      const scope = outermost(at)
      return compared.some(({ node, left, right }) => {
        if (!inside(node, scope)) return false
        const a = batchesIn(left)
        const b = batchesIn(right)
        return (a.includes(one) && b.includes(other)) || (a.includes(other) && b.includes(one))
      })
    }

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

    /**
     * Whether the loop's body compares the index with anything, anywhere
     * (`i === count`, `i + 1 < count`, `i !== last`): a pass that treats one
     * index apart, as a loop to `count` does for its sentinel pass. What the
     * comparison guards is not followed.
     */
    const comparesIndex = (loop: IndexLoop): boolean =>
      compared.some(({ node, left, right }) =>
        inside(node, loop.statement.body) && [left, right].some((side) => terms(side).some((term) => variableOf(term) === loop.variable)))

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
        if (comparisons.has(node.operator)) compared.push({ node, left: node.left, right: node.right })
      },
      CallExpression(node) {
        const [left, right] = node.arguments
        if (left === undefined || right === undefined || node.arguments.length !== 2 || left.type === "SpreadElement" || right.type === "SpreadElement") return
        if (node.callee.type === "MemberExpression" && propertyName(node.callee) === "is" && globalPath(context, node.callee) === "Object.is") compared.push({ node, left, right })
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
          if (count.whole && (loop.direction === "down" || loop.operator === "<=") && !comparesIndex(loop)) {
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
            if (relates(other.id, count.batch.id, access.node)) continue
            if (isGuarded(access.node, loop)) continue
            context.report({ node: access.node, messageId: "otherBatch", data: { access: text(access.node), index: loop.name, count: text(count.node) } })
          }
        }
      }
    }
  }
})
