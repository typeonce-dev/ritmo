import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { calledMethod, docsUrl, stringValue } from "../internal/ast.ts"

const kindForCall = (node: ESTree.CallExpression): { readonly category: string; readonly ownerNode: ESTree.Node; readonly nameArg: ESTree.Node } | undefined => {
  const method = calledMethod(node)
  if (method !== "make" || node.callee.type !== "MemberExpression" || node.callee.object.type !== "Identifier") return undefined
  const owner = node.callee.object.name
  if (owner === "Machine") {
    const game = node.arguments[0]
    const name = node.arguments[1]
    return game !== undefined && name !== undefined ? { category: "state machine", ownerNode: game, nameArg: name } : undefined
  }
  if (owner === "EntityScope") {
    const game = node.arguments[0]
    const name = node.arguments[1]
    return game !== undefined && name !== undefined ? { category: "entity scope", ownerNode: game, nameArg: name } : undefined
  }
  return undefined
}

/**
 * State machine and entity scope names must be unique per game: registering
 * two with the same literal name compiles and throws at module load time.
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Do not declare two state machines or entity scopes with the same name in one scope.",
      url: docsUrl("no-duplicate-name")
    },
    messages: {
      duplicate:
        "Duplicate {{category}} name `{{name}}`: two declarations in this scope share the same name, which throws when the game binds them. Give each {{category}} a unique name."
    },
    schema: []
  },
  create(context) {
    const seenByScope = new Map<unknown, Map<string, ESTree.Node>>()

    return {
      CallExpression(node) {
        const info = kindForCall(node)
        if (info === undefined) return
        const name = stringValue(info.nameArg)
        if (name === undefined) return
        const scope = context.sourceCode.getScope(node)
        const owner = context.sourceCode.getText(info.ownerNode)
        const key = `${owner}:${info.category}:${name}`
        let seen = seenByScope.get(scope)
        if (seen === undefined) {
          seen = new Map()
          seenByScope.set(scope, seen)
        }
        if (seen.has(key)) {
          context.report({
            node: info.nameArg,
            messageId: "duplicate",
            data: { category: info.category, name }
          })
          return
        }
        seen.set(key, info.nameArg)
      }
    }
  }
})
