/* oxlint-disable ritmo/keep-simulation-headless -- render fixture, lives in host/render code */
// Upgrade (0.28): NodeRegistry.make's attach takes one node; options written for the earlier attach(node, parent) do not compile, and the error names attachChild.
import { NodeRegistry } from "@typeonce/ritmo-render"

interface BoxNode { readonly children: Array<BoxNode> }
const rootNode: BoxNode = { children: [] }

export const registry = NodeRegistry.make({
  attach: (node: BoxNode, parent: BoxNode | undefined) => { (parent ?? rootNode).children.push(node) },
  detach: (_node: BoxNode) => {}
})
