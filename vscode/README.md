# Focus Audit for VS Code

Audit keyboard focus in the page you are working on without leaving the editor.

- **Focus Audit: Audit a URL** asks for a URL (defaults to `http://localhost:3000`) and audits it.
- **Focus Audit: Audit this HTML file** runs from the editor or explorer context menu on an `.html` file.
- **Focus Audit: Open the last HTML report** opens the report the run produced.
- **Focus Audit: Clear findings** clears the markers.

Findings appear as Problems, one per rule and control, with the selector in the message. The full report opens as a virtual document with one line per finding, so clicking a problem jumps to it.

It finds what a rule scanner cannot: focus traps, focus landing on an invisible or off-screen control, controls with no visible focus style, positive `tabindex`, a missing skip link, controls the tab order never reaches, and rows that are tabbed against the reading direction in RTL pages.

## Requirements

- Chrome or Chromium installed.
- Node 20 or newer on `PATH` (the default settings run the published tool through `npx`).

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `focusAudit.command` | `npx` | Command that runs the audit |
| `focusAudit.commandArgs` | `-y --package github:cxi09l/focus-audit focus-audit` | Arguments before the target |
| `focusAudit.maxStops` | `60` | How many Tab presses to try |
| `focusAudit.failOn` | `none` | Exit level; the extension reads the report either way |

To use a local checkout instead of the published tool, set `focusAudit.command` to `node` and `focusAudit.commandArgs` to `["/path/to/focus-audit.mjs"]`.

## Limits

The audit loads one page in headless Chrome at 1280x900, presses Tab, and reports what it met. It does not click, so content behind a click needs its own run. The focus-style check compares computed styles, so an indicator drawn with a pseudo-element can be missed; the report says so.
