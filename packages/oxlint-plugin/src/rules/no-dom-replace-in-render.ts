import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { calledMethod, docsUrl, propertyName } from "../internal/ast.ts"
import { createSystemTracker, isFunction } from "../internal/system.ts"

const interactiveTag = /<(?:button|input|select|textarea|a|details|summary|dialog)\b|tabindex\b/i
const renderFunctionName = /^(?:render|draw|update|sync|refresh|paint)/i

const staticText = (node: ESTree.Node): string => {
  if (node.type === "Literal" && typeof node.value === "string") return node.value
  if (node.type === "TemplateLiteral") return node.quasis.map((q) => q.value.raw).join("")
  if (node.type === "BinaryExpression" && node.operator === "+") return staticText(node.left) + staticText(node.right)
  return ""
}

const enclosingFunctionName = (node: ESTree.Node): string | undefined => {
  for (let current = node.parent; current; current = current.parent) {
    if (!isFunction(current)) continue
    if (current.type === "FunctionDeclaration" && current.id !== null) return current.id.name
    if (current.parent?.type === "VariableDeclarator" && current.parent.id.type === "Identifier") return current.parent.id.name
    if (current.parent?.type === "Property" && !current.parent.computed && current.parent.key.type === "Identifier") return current.parent.key.name
    if (current.parent?.type === "MethodDefinition" && !current.parent.computed && current.parent.key.type === "Identifier") return current.parent.key.name
  }
  return undefined
}

/**
 * Rewriting a DOM region with `innerHTML`, `outerHTML`, or `replaceChildren`
 * during rendering destroys focused controls and drops keyboard focus to
 * `<body>`.
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Do not rewrite DOM regions holding controls with innerHTML, outerHTML, or replaceChildren during rendering.",
      url: docsUrl("no-dom-replace-in-render")
    },
    messages: {
      rewrite:
        "`{{op}}` replaces DOM child nodes, which destroys any focused control inside the container and drops keyboard focus to `<body>`. Create controls once and update their `textContent`, attributes, or classes instead."
    },
    schema: []
  },
  create(context) {
    const { systemOf } = createSystemTracker(context, true)

    const inRenderContext = (node: ESTree.Node): boolean => {
      if (systemOf(node) !== undefined) return true
      const fnName = enclosingFunctionName(node)
      return fnName !== undefined && renderFunctionName.test(fnName)
    }

    return {
      AssignmentExpression(node) {
        if (node.left.type !== "MemberExpression") return
        const prop = propertyName(node.left)
        if (prop !== "innerHTML" && prop !== "outerHTML") return
        if (!inRenderContext(node) && !interactiveTag.test(staticText(node.right))) return
        context.report({ node, messageId: "rewrite", data: { op: `${context.sourceCode.getText(node.left)} = ...` } })
      },
      CallExpression(node) {
        if (calledMethod(node) !== "replaceChildren") return
        if (!inRenderContext(node)) return
        context.report({ node, messageId: "rewrite", data: { op: `${context.sourceCode.getText(node.callee)}(...)` } })
      }
    }
  }
})
