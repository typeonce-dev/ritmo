import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-dom-replace-in-render", plugin.rules["no-dom-replace-in-render"]!, {
  valid: [
    // One-time setup/mount functions creating initial DOM controls are allowed.
    `export const makeIcon = (el: HTMLElement) => { el.innerHTML = "<svg></svg>" }`,
    `export const mountMenu = (panel: HTMLElement) => { panel.innerHTML = "<button>Play</button>" }`,
    // Updating textContent/attributes in render preserves focus on controls.
    `export const renderHud = (label: HTMLElement, score: number) => { label.textContent = String(score) }`,
    `export const updateMenu = (btn: HTMLButtonElement, paused: boolean) => { btn.disabled = paused; btn.textContent = paused ? "Resume" : "Pause" }`
  ],
  invalid: [
    {
      code: `export const renderHud = (panel: HTMLElement, score: number) => { panel.innerHTML = "<button>Pause</button>" + score }`,
      errors: [{ messageId: "rewrite" }]
    },
    {
      code: `export const updateMenu = (panel: HTMLElement) => { panel.replaceChildren() }`,
      errors: [{ messageId: "rewrite" }]
    },
    {
      code: `export function drawScoreboard(el: HTMLElement, rows: string) { el.outerHTML = rows }`,
      errors: [{ messageId: "rewrite" }]
    },
    {
      code: `export const syncOverlay = (root: HTMLElement, node: HTMLElement) => { root.replaceChildren(node) }`,
      errors: [{ messageId: "rewrite" }]
    }
  ]
})
