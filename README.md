# Focus Audit

**See what your keyboard users see.** Focus Audit drives a page in a real browser, presses Tab through it, and reports the things automated accessibility scanners leave to a human: the actual focus order, focus traps, invisible focus, positive `tabindex`, and a missing skip link.

[![Demo](https://github.com/cxi09l/focus-audit/actions/workflows/demo.yml/badge.svg)](https://github.com/cxi09l/focus-audit/actions/workflows/demo.yml) [![Live demo](https://img.shields.io/badge/live%20demo-tab%20through%20a%20broken%20page-1f4e79)](https://cxi09l.github.io/focus-audit/)

![Focus Audit pressing Tab through a broken page and listing what it found](demo.gif)

```
npx github:cxi09l/focus-audit https://example.com --html report.html
```

No account, no service, no upload. The page loads in your own headless Chrome and the report is a single HTML file you can open, attach to a ticket or keep as an artifact.

Live demo: [cxi09l.github.io/focus-audit](https://cxi09l.github.io/focus-audit/), a deliberately broken page to tab through and [the report it produces](https://cxi09l.github.io/focus-audit/sample-report.html).

## Why this exists

Rule checkers test what can be written as a rule about one element. Focus is a *sequence*, so axe, pa11y and Lighthouse all stop at the edge of it and tell you to test by hand. That hand test is the one teams skip, and it is the one a keyboard user feels first: a control pulled out of order by `tabindex="1"`, a modal that swallows Tab, a focus ring deleted by a CSS reset.

WCAG asks for exactly these things, at Level A and AA:

| Check | What the tool reports | WCAG |
| --- | --- | --- |
| Focus order | Every Tab stop with its name, selector and position | 2.4.3 Focus Order (A) |
| Focus traps | A Tab sequence that cycles inside a loop, with the loop named | 2.1.2 No Keyboard Trap (A) |
| Invisible focus | A stop that is off-screen, zero-sized, hidden or transparent | 2.4.7 Focus Visible (AA) |
| Focus indicator | Controls whose style does not change at all when focused | 2.4.7 Focus Visible (AA) |
| Skip link | Whether the first stop jumps to the main content | 2.4.1 Bypass Blocks (A) |
| Positive tabindex | Controls forced out of document order | 2.4.3 Focus Order (A) |
| Reading order | A row tabbed against the reading direction (RTL or LTR) | 2.4.3 Focus Order (A) |
| Skip link side | A skip link pinned to the wrong edge in an RTL page | 2.4.1 Bypass Blocks (A) |

## Arabic and right-to-left pages

Most focus bugs in Arabic interfaces are layout bugs that only a keyboard finds. Two of them are visible in the tab sequence itself, so this tool checks them:

- **Reading order.** In a right-to-left page, controls in a row should be tabbed right to left, matching how the row is read. When a row is flipped with `flex-direction: row-reverse`, `float` or absolute positions, the layout runs one way and the tab order runs the other, and a keyboard user meets the row backwards. The same check runs the other way round on a left-to-right page.
- **Skip link side.** A skip link pinned with `left: 8px` from an LTR template shows up at the end of the line in an RTL page. It belongs on the right, or positioned with `inset-inline-start`.

Both are warnings, and both name the controls involved. Two fixtures in this repo cover them: `fixtures/rtl-good.html` (correct RTL page, no findings) and `fixtures/rtl-bad.html` (flipped row and a left skip link).

```bash
npx github:cxi09l/focus-audit https://example.com/ar --fail-on warning
```

What this does not do: it does not check bidirectional text rendering, the position of the caret in a mixed-direction field, or whether an Arabic font is available. Those need a different kind of test.

## Quick start

```bash
# needs Node 20+ and Chrome or Chromium on the machine
npx github:cxi09l/focus-audit https://example.com --html report.html

# a local file works too
npx github:cxi09l/focus-audit ./dist/index.html --html report.html

# fail the run on warnings as well as errors
npx github:cxi09l/focus-audit https://staging.example.com --fail-on warning
```

From a clone:

```bash
git clone https://github.com/cxi09l/focus-audit
cd focus-audit
npm install            # playwright-core only, no browser download
node focus-audit.mjs fixtures/bad.html --html report.html
```

If Chrome is somewhere unusual, set `CHROME_PATH`. The tool looks for `CHROME_PATH`, then the usual Chrome and Chromium locations on macOS, Linux and Windows, then the browser Playwright installed.

## What a report looks like

Open [`sample-report.html`](sample-report.html) in the repo, or the live copy on the project page. It is generated from `fixtures/bad.html`, a deliberately broken page with a trap, an off-screen link, a deleted focus ring, `tabindex="1"` and no skip link. Each finding carries its rule, its explanation and the selector to fix.

The report also shows the page itself: a screenshot taken in the same run, with every problem marked on the control that has it, numbered, and a legend that says what each number means. A control that has no visible box because it was moved off-screen gets a pinned marker at the edge instead, so it is still findable. `--no-shot` turns the screenshot off.

The console output is the short version:

```
Focus audit: file:///…/fixtures/bad.html
  stops: 10 · focusable in DOM: 12 · errors: 2 · warnings: 3
   1. Filter — #first [no indicator, tabindex=1]
   …
  ERROR invisible-focus: Focus lands on a control that cannot be seen …
  ERROR focus-trap: Tab cycled back to this control after 2 stops …
```

## In the editor (VS Code)

The `vscode/` folder holds a VS Code extension. It runs the same audit and puts each finding in Problems, one per rule and control, with the selector in the message.

- **Focus Audit: Audit a URL** asks for a URL (defaults to `http://localhost:3000`).
- **Focus Audit: Audit this HTML file** works from the editor or the explorer context menu.
- **Focus Audit: Open the last HTML report** opens the report the run wrote.

Build it from source:

```bash
cd vscode
npm install
npm run compile
npx @vscode/vsce package --no-dependencies
code --install-extension focus-audit-vscode-0.1.0.vsix
```

It needs Chrome or Chromium and Node 20 on `PATH`, because by default it runs the published tool through `npx`. Point `focusAudit.command` at `node` and `focusAudit.commandArgs` at a local `focus-audit.mjs` to use a checkout instead.

## For coding agents (MCP)

Focus Audit ships an MCP server, so an agent writing UI can audit what it just wrote and fix it in the same session. Four tools: `audit_url` (a dev server or any URL), `audit_html` (markup you are still writing, no server needed), `audit_file` (a build output), and `fix_guide` (the exact change for a rule it reported).

Claude Code:

```bash
claude mcp add focus-audit -- npx -y --package github:cxi09l/focus-audit focus-audit-mcp
```

Any client that reads `.mcp.json` (Cursor, Claude Desktop, VS Code):

```json
{
  "mcpServers": {
    "focus-audit": {
      "command": "npx",
      "args": ["-y", "--package", "github:cxi09l/focus-audit", "focus-audit-mcp"]
    }
  }
}
```

Then a prompt like "audit http://localhost:3000 for keyboard focus problems and fix what you find" has something to call. `skills/focus-audit/SKILL.md` in this repo is a ready-made skill that tells the agent the loop: audit, read the rule, fix the source, audit again, report the before and after counts.

Results come back twice: as text the model can read, and as `structuredContent` with the findings, the tab order and the report path, for clients that want the data.

## In CI

The whole workflow, with the comment step that makes this useful on a pull request:

```yaml
# .github/workflows/focus.yml
name: Focus audit
on: pull_request

permissions:
  contents: read
  pull-requests: write

jobs:
  focus:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: cxi09l/focus-audit@v1.7.0
        with:
          url: https://staging.example.com
          fail-on: error
          report: focus-report.html
```

On a pull request the action posts the result as a comment: the counts, a table of what broke, the selector for each finding and a link to the run. It edits its own previous comment on later pushes instead of adding a new one, so the pull request stays readable.

`pull-requests: write` is what lets it comment. Without it the audit still runs and the job still fails at your level; only the comment is skipped. Set `comment: 'false'` to turn the comment off.

The action writes the HTML and JSON reports to the workspace, so upload `focus-report.html` as an artifact if you want the full report next to the run.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `--max-stops N` | `60` | How many Tab presses to try before stopping |
| `--json FILE` | – | Write the raw result as JSON |
| `--html FILE` | – | Write the self-contained HTML report |
| `--fail-on LEVEL` | `error` | `error`, `warning` or `none` |
| `--timeout MS` | `30000` | Page load timeout |
| `--quiet` | off | Print findings only, not every stop |
| `--no-shot` | off | Do not embed a page screenshot in the HTML report |
| `--save-baseline FILE` | – | Write this run's findings to a baseline file |
| `--baseline FILE` | – | Report findings already in that baseline as known, and do not fail on them |

Exit codes: `0` clean at the chosen level, `1` findings at that level, `2` the tool could not run (bad option, no browser, page failed to load).

## Baselines: fail only on what you broke

A page that already has ten findings should not turn every pull request red. Record them once, then fail only on what is new:

```bash
# once, on the current code
npx github:cxi09l/focus-audit https://staging.example.com --save-baseline focus-baseline.json

# in CI, from then on
npx github:cxi09l/focus-audit https://staging.example.com --baseline focus-baseline.json
```

```
Focus audit: https://staging.example.com
  stops: 60 · focusable in DOM: 215 · errors: 4 (0 new) · warnings: 2 (1 new)
  [known] ERROR invisible-focus: Focus lands on a control that cannot be seen (moved off-screen). ...
  WARNING skip-link-missing: The first Tab stop is "Filter", not a skip link, ...
```

Findings are matched by rule, selector and message (digits ignored), so counts can change without breaking the match. The HTML report marks known findings the same way, and the exit code counts only new ones. Re-run `--save-baseline` after you fix things, so fixed findings drop out of the baseline instead of lingering in it.

## How it works

1. Load the URL in headless Chromium at 1280×900.
2. Press Tab, one stop at a time, and describe the focused element: tag, role, accessible name, selector, position, computed visibility.
3. At each stop, read the computed style, blur, read it again, and re-focus. If nothing changed, there is no visible focus indicator.
4. If a selector repeats, Tab is cycling: report the trap and stop.
5. Compare the number of stops with the number of focusable elements in the document, and say when the run did not reach them all.

Nothing is clicked and nothing is submitted, so the run reflects the page as it loads. That is the honest scope of the tool, not a limitation to hide: a flow behind a click needs its own audit.

## Limits

- Focus inside iframes is not followed; the report counts the frames it skipped.
- The focus-indicator check is a heuristic. Indicators drawn with pseudo-elements or canvas can be missed, and the report says so rather than guessing.
- Two things are deliberately not reported as bugs: a control that slides into view on focus is judged after its transition, and the empty zero-size element that focus-trap libraries park in the tab order is counted as a sentinel and mentioned at info level instead of being called a lost cursor.
- One browser, one viewport, one load. Dynamic content can change the order between runs.
- It is not a replacement for axe or for testing with a real screen reader. It covers the sequence those tools leave to you.

## Development

```bash
npm install
npm test          # runs the CLI against four fixtures with node:test
```

`test.mjs` runs the CLI as a subprocess against the four pages in `fixtures/`. The fixtures are the contract: `good.html` must stay clean, `bad.html` must keep producing exactly the five findings the tests assert, `custom-focus.html` proves the indicator heuristic does not fire on a valid custom style, and `warnings.html` keeps `--fail-on` honest.

MIT licensed. Issues and pull requests are welcome.
