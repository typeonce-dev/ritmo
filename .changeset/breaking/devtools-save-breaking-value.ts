import type { Session } from "@typeonce/ritmo-devtools"

export const labels: Record<Session.Warning["code"], string> = {
  "missed-read": "",
  "pending-commands": "",
  "pending-next-state": "",
  "transition-failed": "",
  "discarded-messages": "",
  "sent-event-unread": "",
  "system-failed": "",
  "non-finite-value": "",
  "out-of-range": "",
  "population-growing": "",
  "ignored-failure": ""
}
