import type * as Debug from "@typeonce/ritmo/Debug"

export const labels: Record<Debug.Lint["code"], string> = {
  "event-never-read": "",
  "relation-failure-never-read": "",
  "event-never-written": "",
  "next-state-never-applied": "",
  "resource-changed-never-written": "",
  "component-never-read": "",
  "read-before-write": "",
  "this-tick-order": "",
  "command-permission-unused": "",
  "requirement-violated": "",
  "next-state-replaced": "",
  "stale-target": "",
  "schema-failure-unread": "",
  "stream-loss-unread": "",
  "scope-trigger-never-applied": "",
  "service-consumed-twice": "",
  "service-lint": "",
  "save-schema-changed": "",
  "save-schema-unpinned": "",
  "save-schema-undescribable": "",
  "save-schema-unconstrained": "",
  "queued-commands-unapplied": "",
  "rendersync-written-renderable": "",
  "render-writes-saved-world": "",
  "transient-component-never-inserted": ""
}
