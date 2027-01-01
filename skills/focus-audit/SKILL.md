---
name: focus-audit
description: Audit and fix keyboard focus in a UI you are building or changing: focus traps, focus landing on invisible controls, missing focus indicators, positive tabindex, missing skip links. Use after adding dialogs, menus, custom widgets, route changes or any interactive component, or when asked to check keyboard accessibility.
---

# Focus Audit

Focus problems are invisible to rule-based accessibility scanners, because focus is a
sequence, not a property of one element. This skill runs a real browser, presses Tab
through the page and reports what a keyboard-only user would hit.

## When to run it

- After adding or changing a dialog, modal, menu, dropdown, combobox, tab list, carousel,
  custom checkbox, or anything that manages focus.
- After a route change or a new page layout.
- When the user asks whether the interface is keyboard accessible.
- Before you say a UI change is done, if the change is interactive.

## How to run it

With the MCP server connected (tools `audit_url`, `audit_html`, `audit_file`, `fix_guide`):

1. If the UI is a dev server, call `audit_url` with the local URL, for example
   `http://localhost:3000`. If you are writing a component before it is wired up, call
   `audit_html` with the markup.
2. Read the errors first. Each finding names the rule, the selector and the element name.
3. Call `fix_guide` with the rule name to get the specific change to make.
4. Make the fix in the source, then run the same audit again. Repeat until there are no
   errors. Do not stop at one pass: a fix for a trap often changes the tab order.
5. Tell the user what changed, and quote the before and after error counts.

Without MCP, the same thing from the shell:

```bash
npx github:cxi09l/focus-audit http://localhost:3000 --fail-on error
```

Exit code 1 means findings at that level, 2 means the audit could not run (bad URL, no
browser, page failed to load). A `--json report.json` file has the machine-readable result.

## Rules and what they mean

| Rule | Meaning | Usual fix |
| --- | --- | --- |
| `focus-trap` | Tab cycles inside a small loop | Let Tab leave, or implement a real trap that Escape exits and that returns focus |
| `invisible-focus` | Focus lands somewhere the user cannot see | Remove off-screen focusable helpers from the tab order (`tabindex="-1"`), hide properly |
| `no-focus-indicator` | The focused control looks identical to the unfocused one | Add `:focus-visible` styling; never `outline: none` without a replacement |
| `positive-tabindex` | A control is pulled out of document order | Remove the number, reorder the DOM, use `0`/`-1` only |
| `skip-link-missing` | First Tab stop is not a skip link | Add a skip link first in the DOM, visually hidden until focused |
| `not-all-reached` | The run stopped before reaching every control | Fix the trap first, or raise `--max-stops` |

## Guardrails

- Never report a pass you did not run. A clean result means the audit ran and found nothing.
- `no-focus-indicator` is a style comparison, so a valid indicator drawn with a
  pseudo-element can be reported. Check by tabbing before you change working CSS.
- The audit covers one page, one viewport, one load. Content behind a click needs its own run.
- Fix the cause, not the symptom: do not add a fake focus ring on a control that is hidden,
  and do not remove a control from the tab order to silence a trap.
