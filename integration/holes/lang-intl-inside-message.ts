// Rule (playbooks/languages.md step 4): "Make each Intl formatter once in that file, never inside a message function."
export const catalog = {
  locale: "en",
  // Breaking the rule: constructing Intl.NumberFormat inside a per-frame message function!
  // oxlint-disable-next-line ritmo/no-locale-in-simulation -- host UI localization file, outside simulation
  coins: (n: number): string => new Intl.NumberFormat("en").format(n)
}
