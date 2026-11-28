// Rule (playbooks/ui-and-render.md step 7): "Never rewrite a region that holds a DOM control (innerHTML, replaceChildren)."
// oxlint-disable-next-line ritmo/keep-simulation-headless -- this fixture tests host UI code
export const renderHud = (panel: HTMLElement, score: number): void => {
  // Breaking the rule: rewriting a region holding a button with innerHTML drops keyboard focus to <body>!
  panel.innerHTML = `<button>Pause</button><span>${score}</span>`
}
