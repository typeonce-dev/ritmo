import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-intl-in-function", plugin.rules["no-intl-in-function"]!, {
  valid: [
    // Module-level formatter reused inside a message/render function.
    `const numberFmt = new Intl.NumberFormat("en"); export const coins = (n: number) => numberFmt.format(n)`,
    `const dateFmt = new Intl.DateTimeFormat("en", { dateStyle: "short" }); export function savedAt(d: Date) { return dateFmt.format(d) }`,
    // One-time locale factory creating formatters once and capturing them for returned message functions.
    `export const makeMessages = (locale: string) => { const nf = new Intl.NumberFormat(locale); const pr = new Intl.PluralRules(locale); return { coins: (n: number) => nf.format(n), plural: (n: number) => pr.select(n) } }`,
    // Non-Intl constructor inside a function.
    `export const makeDate = (ms: number) => new Date(ms).toISOString()`
  ],
  invalid: [
    {
      code: `export const coins = (n: number) => new Intl.NumberFormat("en").format(n)`,
      errors: [{ messageId: "insideFunction", data: { name: "Intl.NumberFormat" } }]
    },
    {
      code: `export function label(n: number) { const fmt = new Intl.NumberFormat("en", { notation: "compact" }); return fmt.format(n) }`,
      errors: [{ messageId: "insideFunction", data: { name: "Intl.NumberFormat" } }]
    },
    {
      code: `export const listItems = (items: ReadonlyArray<string>) => new Intl.ListFormat("en").format(items)`,
      errors: [{ messageId: "insideFunction", data: { name: "Intl.ListFormat" } }]
    },
    {
      code: `export const sortNames = (names: Array<string>) => { const c = new Intl.Collator("en"); return names.sort((a, b) => c.compare(a, b)) }`,
      errors: [{ messageId: "insideFunction", data: { name: "Intl.Collator" } }]
    }
  ]
})
