#!/usr/bin/env node
/**
 * Focus Audit MCP server.
 *
 * Lets a coding agent audit keyboard focus on the interface it is building and
 * get back findings it can act on: focus traps, invisible focus, missing focus
 * indicators, positive tabindex, missing skip links, unreachable controls.
 *
 * Speaks the Model Context Protocol over stdio. Nothing is printed to stdout
 * except protocol messages; diagnostics go to stderr.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, '..', 'focus-audit.mjs');
const VERSION = '1.7.0';
const MAX_STOPS_DEFAULT = 60;
const RUN_TIMEOUT_MS = 180_000;

function runCli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      stderr += '\nTimed out after ' + RUN_TIMEOUT_MS / 1000 + 's';
    }, RUN_TIMEOUT_MS);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: 2, stdout, stderr: stderr + '\n' + error.message });
    });
  });
}

async function auditTarget(target, options = {}) {
  const workDir = options.outputDir
    ? await (async () => { await mkdir(options.outputDir, { recursive: true }); return options.outputDir; })()
    : await mkdtemp(path.join(tmpdir(), 'focus-audit-'));
  const jsonPath = path.join(workDir, 'focus-audit.json');
  const htmlPath = path.join(workDir, 'focus-audit.html');
  const maxStops = String(options.maxStops ?? MAX_STOPS_DEFAULT);

  const { code, stderr } = await runCli([
    CLI, target,
    '--json', jsonPath,
    '--html', htmlPath,
    '--max-stops', maxStops,
    '--fail-on', 'none',
  ]);

  if (code === 2) {
    throw new Error('Focus Audit could not run: ' + (stderr.trim() || 'unknown error'));
  }

  let result;
  try {
    result = JSON.parse(await readFile(jsonPath, 'utf8'));
  } catch (error) {
    throw new Error('Focus Audit produced no JSON report: ' + (stderr.trim() || error.message));
  }
  return { result, htmlPath, jsonPath };
}

function findingLine(finding) {
  const where = finding.selector ? ' [' + finding.selector + ']' : '';
  return '- ' + finding.rule + where + ': ' + finding.message;
}

function summaryText(result, htmlPath, extraNote) {
  const s = result.summary || { errors: 0, warnings: 0, stops: 0 };
  const lines = [];
  lines.push('Focus audit: ' + result.url);
  lines.push(s.stops + ' tab stops, ' + (result.totalFocusable ?? '?') + ' focusable controls in the DOM, '
    + s.errors + ' errors, ' + s.warnings + ' warnings');
  if (extraNote) lines.push(extraNote);

  const errors = (result.findings || []).filter((f) => f.level === 'error');
  const warnings = (result.findings || []).filter((f) => f.level === 'warning');

  if (errors.length) {
    lines.push('');
    lines.push('Errors (a keyboard user is blocked or lost here):');
    for (const f of errors) lines.push(findingLine(f));
  }
  if (warnings.length) {
    lines.push('');
    lines.push('Warnings:');
    for (const f of warnings) lines.push(findingLine(f));
  }
  if (!errors.length && !warnings.length) {
    lines.push('');
    lines.push('No focus problems found on this load.');
  }

  lines.push('');
  lines.push('Tab order: ' + (result.stops || []).map((stop) => (stop.name || stop.selector || stop.tag)).join(' -> '));
  lines.push('HTML report: ' + htmlPath);
  lines.push('Fix the errors first, then run the same audit again to confirm.');
  return lines.join('\n');
}

function structured(result, htmlPath) {
  return {
    url: result.url,
    version: result.version,
    summary: result.summary,
    totalFocusable: result.totalFocusable,
    findings: (result.findings || []).map((f) => ({
      level: f.level,
      rule: f.rule,
      message: f.message,
      selector: f.selector,
      selectors: f.selectors,
    })),
    tabOrder: (result.stops || []).map((s) => ({
      order: s.order,
      selector: s.selector,
      name: s.name,
      role: s.role,
      tag: s.tag,
      offscreen: s.offscreen,
      visibleFocus: s.visibleFocus,
    })),
    htmlReport: htmlPath,
  };
}

function toolResult(payload, text) {
  return {
    content: [{ type: 'text', text }],
    structuredContent: payload,
  };
}

const server = new McpServer({
  name: 'focus-audit',
  version: VERSION,
});

const commonShape = {
  max_stops: z.number().int().min(1).max(500).optional()
    .describe('How many Tab presses to try before stopping. Default 60.'),
  output_dir: z.string().optional()
    .describe('Directory for the HTML and JSON reports. Defaults to a fresh temp directory.'),
};

server.registerTool(
  'audit_url',
  {
    title: 'Audit keyboard focus on a URL',
    description:
      'Load a page in headless Chrome, press Tab through it, and report keyboard focus problems: '
      + 'focus traps, focus landing on an invisible or off-screen control, controls with no focus '
      + 'indicator, positive tabindex, a missing skip link, and controls the tab order never reaches. '
      + 'Use it on a local dev server (http://localhost:3000) or a staging URL after changing focusable UI.',
    inputSchema: {
      url: z.string().describe('Page to audit: an http(s) URL, or a file path such as ./dist/index.html'),
      ...commonShape,
    },
  },
  async ({ url, max_stops, output_dir }) => {
    try {
      const { result, htmlPath } = await auditTarget(url, { maxStops: max_stops, outputDir: output_dir });
      return toolResult(structured(result, htmlPath), summaryText(result, htmlPath));
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  },
);

server.registerTool(
  'audit_html',
  {
    title: 'Audit keyboard focus on an HTML string',
    description:
      'Audit a snippet or full document of HTML that you are writing, without starting a server. '
      + 'The HTML is written to a temporary file and opened in headless Chrome. Use this to check a '
      + 'component or page before it is wired into the app.',
    inputSchema: {
      html: z.string().min(1).describe('The HTML to audit, as a full document or a fragment'),
      ...commonShape,
    },
  },
  async ({ html, max_stops, output_dir }) => {
    try {
      const dir = output_dir || await mkdtemp(path.join(tmpdir(), 'focus-audit-html-'));
      if (output_dir) await mkdir(output_dir, { recursive: true });
      const file = path.join(dir, 'snippet.html');
      await writeFile(file, html, 'utf8');
      const { result, htmlPath } = await auditTarget(file, { maxStops: max_stops, outputDir: dir });
      return toolResult(structured(result, htmlPath), summaryText(result, htmlPath));
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  },
);

server.registerTool(
  'audit_file',
  {
    title: 'Audit keyboard focus on a local HTML file',
    description: 'Audit an HTML file on disk, such as a build output (dist/index.html) or a fixture.',
    inputSchema: {
      path: z.string().describe('Path to the HTML file to audit'),
      ...commonShape,
    },
  },
  async ({ path: filePath, max_stops, output_dir }) => {
    try {
      const { result, htmlPath } = await auditTarget(filePath, { maxStops: max_stops, outputDir: output_dir });
      return toolResult(structured(result, htmlPath), summaryText(result, htmlPath));
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  },
);

server.registerTool(
  'fix_guide',
  {
    title: 'How to fix each Focus Audit finding',
    description:
      'Get the remediation for a rule this server reports (focus-trap, invisible-focus, '
      + 'no-focus-indicator, positive-tabindex, skip-link-missing, not-all-reached), with the code '
      + 'change to make. Call it after an audit so the fix matches the finding.',
    inputSchema: {
      rule: z.enum([
        'focus-trap',
        'invisible-focus',
        'no-focus-indicator',
        'positive-tabindex',
        'skip-link-missing',
        'reading-order-reversed',
        'rtl-skip-link-side',
        'not-all-reached',
        'iframes-not-audited',
        'focus-sentinels',
        'labelled-hidden-input',
        'inline-wrapper-focus',
        'tab-stopped',
        'page-status',
      ]).describe('The rule name from an audit finding'),
    },
  },
  async ({ rule }) => {
    const guide = GUIDES[rule];
    if (!guide) {
      return { isError: true, content: [{ type: 'text', text: 'No guide for rule ' + rule }] };
    }
    return { content: [{ type: 'text', text: guide }] };
  },
);

const GUIDES = {
  'focus-trap': [
    'focus-trap (WCAG 2.1.2 No Keyboard Trap, Level A)',
    '',
    'Tab is cycling inside a small set of controls, so anything outside the loop cannot be reached.',
    '',
    'Common causes and fixes:',
    '- A modal or menu that handles keydown and calls preventDefault on Tab without releasing focus:',
    '  keep focus inside the dialog with a real focus trap, and let Escape close it and return focus',
    '  to the element that opened it.',
    '- An element with tabindex="0" on a container plus focus handlers that re-focus the first child:',
    '  remove the handler and let the browser move focus, or implement the trap only while the',
    '  overlay is open.',
    '- A roving-tabindex widget (toolbar, tab list) that never handles the boundary: make Tab leave',
    '  the widget and use arrow keys inside it.',
  ].join('\n'),

  'invisible-focus': [
    'invisible-focus (WCAG 2.4.7 Focus Visible, Level AA)',
    '',
    'Focus lands on a control the user cannot see: moved off-screen, zero-sized, hidden, or transparent.',
    '',
    'Fixes:',
    '- Remove focusable off-screen helpers from the tab order: use tabindex="-1" and focus them',
    '  programmatically, or hidden/aria-hidden until they are shown.',
    '- Do not use position:absolute; left:-9999px for anything a keyboard user must reach.',
    '- Make sure a visually hidden class also removes it from layout with clip-path, not by moving it.',
    '- If a control is conditionally hidden, also set disabled or tabindex="-1" so Tab skips it.',
  ].join('\n'),

  'no-focus-indicator': [
    'no-focus-indicator (WCAG 2.4.7 Focus Visible, Level AA)',
    '',
    'The focused control looked identical to the unfocused one: no change in outline, box-shadow,',
    'border or background.',
    '',
    'Fixes:',
    '- Never write outline: none or outline: 0 without a replacement in :focus-visible.',
    '- Give every interactive element a visible style:',
    '  :focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }',
    '- Prefer :focus-visible over :focus so mouse users do not see the ring but keyboard users do.',
    '- Check the rule actually wins: a component library reset can override it, and overflow: hidden',
    '  on a parent can clip an outline. Use a box-shadow ring when the outline would be clipped.',
    '',
    'This check compares computed styles before and after focus. An indicator drawn with a',
    'pseudo-element or on a child element can be missed, so a warning here is worth a manual Tab.',
  ].join('\n'),

  'positive-tabindex': [
    'positive-tabindex (WCAG 2.4.3 Focus Order, Level A)',
    '',
    'A tabindex greater than 0 pulls the control out of document order and makes the sequence',
    'depend on numbers instead of layout.',
    '',
    'Fixes:',
    '- Remove positive tabindex values; reorder the DOM so the visual order matches the tab order.',
    '- Use tabindex="0" to make a non-interactive element focusable, and tabindex="-1" for',
    '  programmatic focus only.',
    '- In a grid or table, do not number cells; use a roving tabindex with arrow-key navigation.',
  ].join('\n'),

  'skip-link-missing': [
    'skip-link-missing (WCAG 2.4.1 Bypass Blocks, Level A)',
    '',
    'The first Tab stop is not a skip link, so a keyboard user must pass the whole navigation on',
    'every page.',
    '',
    'Fixes:',
    '- Put a skip link first in the DOM, before the header:',
    '  <a class="skip" href="#main">Skip to main content</a>',
    '- Hide it visually until focused, never with display:none:',
    '  .skip { position:absolute; left:-9999px } .skip:focus { left:8px; top:8px }',
    '- Point it at the main landmark id and make sure that element has tabindex="-1" so focus moves.',
    '- Single-page apps: after routing, move focus to the main heading, not to the body.',
  ].join('\n'),

  'reading-order-reversed': [
    'reading-order-reversed (WCAG 2.4.3 Focus Order, Level A)',
    '',
    'A row of controls is tabbed in the opposite direction to the reading order: left to right in a',
    'right-to-left page, or right to left in a left-to-right page. The layout was flipped without',
    'flipping the DOM.',
    '',
    'Fixes:',
    '- In RTL, let the normal flex or grid flow lay the row out; do not add flex-direction: row-reverse',
    '  or float rules copied from an LTR template.',
    '- Reorder the DOM to the reading order and let CSS place it, instead of using order, direction or',
    '  absolute positions to move items around.',
    '- If a specific row must stay LTR (a code sample, a numeric stepper), set dir="ltr" on that row so',
    '  the direction is explicit rather than accidental.',
  ].join('\n'),

  'rtl-skip-link-side': [
    'rtl-skip-link-side (WCAG 2.4.1 Bypass Blocks, Level A)',
    '',
    'The skip link sits on the left edge of a right-to-left page, so it appears at the end of the line',
    'rather than where the reader starts.',
    '',
    'Fixes:',
    '- Position the skip link with inset-inline-start instead of left, so it follows the page direction.',
    '- Or place it with right: 8px in RTL stylesheets and left: 8px in LTR ones.',
    '- Keep the same rule for anything else pinned to a side: close buttons, back links, floating actions.',
  ].join('\n'),

  'not-all-reached': [
    'not-all-reached (WCAG 2.4.3 Focus Order, Level A)',
    '',
    'The audit ran out of Tab stops before reaching every focusable element in the document.',
    '',
    'Usually one of:',
    '- A focus trap earlier in the page is keeping focus inside a loop; fix that first.',
    '- The run hit --max-stops. Raise it and audit again.',
    '- Controls are added after the audit started (lazy content); audit the state where they exist.',
  ].join('\n'),

  'iframes-not-audited': [
    'iframes-not-audited (scope note)',
    '',
    'Focus inside iframes is not followed, so a frame that swallows Tab looks like the end of the page.',
    '',
    'Handle iframes by auditing the framed page on its own URL, and by giving each iframe a title.',
  ].join('\n'),

  'focus-sentinels': [
    'focus-sentinels (scope note, not a bug)',
    '',
    'An empty, zero-size element is in the tab order. Focus-trap libraries (react-focus-lock,',
    'focus-trap, and the dialog primitives built on them) add these to notice when focus leaves a',
    'dialog. They are invisible on purpose and nothing to fix.',
    '',
    'Worth a look only if the number is large or they appear outside a dialog: then a component may',
    'be leaving stray tabindex="0" elements behind.',
  ].join('\n'),

  'inline-wrapper-focus': [
    'inline-wrapper-focus (not a bug)',
    '',
    'The focusable element reports a 0x0 box but wraps visible content, typically an inline anchor',
    'around an absolutely positioned heading in a navigation bar. The browser draws the focus ring',
    'around that content, so the user does see where focus is.',
    '',
    'Worth a look only if the content inside the wrapper is itself invisible.',
  ].join('\n'),

  'tab-stopped': [
    'tab-stopped (check by hand, WCAG 2.1.2 No Keyboard Trap)',
    '',
    'Tab did not move focus at this control, so the run stopped. Two causes:',
    '',
    '- The page ran out of focusable controls. Nothing to fix; the sequence simply ended here.',
    '- A script holds focus: a keydown handler that calls preventDefault on Tab and re-focuses the',
    '  same element. That is a keyboard trap. Let Tab through, or move focus to the next control.',
    '',
    'Press Tab once yourself to tell which one it is before changing anything.',
  ].join('\n'),

  'labelled-hidden-input': [
    'labelled-hidden-input (not a bug)',
    '',
    'The control is invisible on purpose: a radio or checkbox with opacity 0 inside a styled label.',
    'Focus lands on it and the label shows the focus ring, which is the intended pattern for custom',
    'radio groups and switches.',
    '',
    'Worth a look only if the label does not actually show a focus ring: then add',
    '`:focus-within` styling to the label, or make the input itself visible.',
  ].join('\n'),

  'page-status': [
    'page-status (scope note)',
    '',
    'The page did not finish loading cleanly. Fix the load first: a page that errors out has no',
    'meaningful tab order to audit.',
  ].join('\n'),
};

const transport = new StdioServerTransport();
await server.connect(transport);
