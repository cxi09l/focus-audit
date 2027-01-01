#!/usr/bin/env node
/**
 * Focus Audit — drive a page with the keyboard and report what a keyboard user meets:
 * focus order, invisible focus, focus traps, positive tabindex, skip link, and focus lost mid-run.
 *
 * Usage:
 *   node focus-audit.mjs <url> [--max-stops 60] [--json report.json] [--html report.html]
 *                            [--fail-on error|warning|none] [--timeout 30000] [--quiet]
 *
 * Exit code: 1 when findings reach the --fail-on level (default: error), else 0.
 */
import { writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const HELP = `Focus Audit — keyboard focus auditing for web pages

  node focus-audit.mjs <url> [options]

Options
  --max-stops N     How many Tab presses to try (default 60)
  --json FILE       Write the raw result as JSON
  --html FILE       Write a self-contained HTML report
  --fail-on LEVEL   error (default), warning, or none
  --timeout MS      Page load timeout (default 30000)
  --quiet           Only print the findings summary
  --no-shot         Do not embed a page screenshot in the HTML report
  --help            Show this help

The page is loaded in headless Chromium, tabbed through once forward and once
backward from the first stop, and every stop is described. Nothing is clicked
and no network request is made beyond loading the page itself.`;

function parseArgs(argv) {
  const options = { maxStops: 60, failOn: 'error', timeout: 30000, quiet: false };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { options.help = true; continue; }
    if (arg === '--quiet') { options.quiet = true; continue; }
    if (arg === '--no-shot') { options.shot = false; continue; }
    if (arg === '--max-stops') { options.maxStops = Number(argv[++i]); continue; }
    if (arg === '--json') { options.json = argv[++i]; continue; }
    if (arg === '--html') { options.html = argv[++i]; continue; }
    if (arg === '--fail-on') { options.failOn = argv[++i]; continue; }
    if (arg === '--baseline') { options.baseline = argv[++i]; continue; }
    if (arg === '--save-baseline') { options.saveBaseline = argv[++i]; continue; }
    if (arg === '--timeout') { options.timeout = Number(argv[++i]); continue; }
    if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    rest.push(arg);
  }
  if (rest[0]) options.url = rest[0];
  if (!['error', 'warning', 'none'].includes(options.failOn)) throw new Error('--fail-on must be error, warning or none');
  if (!Number.isFinite(options.maxStops) || options.maxStops < 1) throw new Error('--max-stops must be a positive number');
  return options;
}

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) || null;
}

async function loadChromium() {
  const attempts = [];
  const require = createRequire(import.meta.url);
  for (const spec of ['playwright', 'playwright-core']) {
    try {
      const module = require(spec);
      if (module.chromium) return module.chromium;
    } catch (error) { attempts.push(`${spec}: ${error.code || error.message}`); }
  }
  throw new Error(`Playwright is not installed. Run "npm i playwright && npx playwright install chromium". Tried: ${attempts.join('; ')}`);
}

// Runs in the page: describe one element without mutating it.
const DESCRIBE = `(el) => {
  if (!el || el === document.body || el === document.documentElement) return null;
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const labelText = el.getAttribute('aria-labelledby')
    ? (document.getElementById(el.getAttribute('aria-labelledby'))?.textContent || '')
    : '';
  const name = (el.getAttribute('aria-label') || labelText || (el.labels && el.labels[0] && el.labels[0].textContent) || el.textContent || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || '')
    .replace(/\\s+/g, ' ').trim().slice(0, 80);
  const path = [];
  let node = el;
  while (node && node.nodeType === 1 && path.length < 5) {
    if (node.id) { path.unshift('#' + CSS.escape(node.id)); break; }
    const tag = node.tagName.toLowerCase();
    const siblings = node.parentElement ? [...node.parentElement.children].filter((s) => s.tagName === node.tagName) : [node];
    path.unshift(siblings.length > 1 ? tag + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')' : tag);
    node = node.parentElement;
  }
  const offscreen = rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth + 2000 || rect.top >= innerHeight + 2000;
  const zeroSize = rect.width < 1 || rect.height < 1;
  return {
    selector: path.join(' > '),
    tag: el.tagName.toLowerCase(),
    role: el.getAttribute('role') || '',
    name,
    type: el.getAttribute('type') || '',
    tabindex: el.getAttribute('tabindex'),
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
    offscreen,
    zeroSize,
    opacity: style.opacity,
    visibility: style.visibility,
    display: style.display,
    inViewport: rect.top < innerHeight && rect.bottom > 0 && rect.left < innerWidth && rect.right > 0,
    scrollY: Math.round(window.scrollY),
    dir: style.direction,
    focusStyle: {
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
      boxShadow: style.boxShadow,
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
      color: style.color,
    },
    insideDialog: Boolean(el.closest('dialog[open],[role="dialog"],[aria-modal="true"]')),
    isSkipLink: el.tagName === 'A' && (el.getAttribute('href') || '').startsWith('#'),
    childCount: el.children.length,
    childBox: (() => {
      for (const child of el.children) {
        const r = child.getBoundingClientRect();
        if (r.width > 1 && r.height > 1) return { width: Math.round(r.width), height: Math.round(r.height) };
      }
      return null;
    })(),
  };
}`;

const FOCUSABLES = `(() => {
  const selector = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex],[contenteditable="true"],audio[controls],video[controls]';
  const nodes = [...document.querySelectorAll(selector)].filter((el) => {
    if (el.disabled) return false;
    if (el.getAttribute('tabindex') === '-1') return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  });
  return nodes.length;
})()`;

async function audit(url, options) {
  const chromium = await loadChromium();
  const executablePath = findBrowser() || undefined;
  const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
  const startedAt = new Date().toISOString();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('pageerror', (error) => consoleErrors.push(String(error.message).slice(0, 200)));
    const response = await page.goto(url, { waitUntil: 'load', timeout: options.timeout });
    const status = response ? response.status() : null;
    await page.waitForTimeout(150);
    const totalFocusable = await page.evaluate(FOCUSABLES);
    const pageDir = await page.evaluate(() => getComputedStyle(document.documentElement).direction || 'ltr');
    const iframes = await page.evaluate(() => document.querySelectorAll('iframe').length);

    const stops = [];
    const findings = [];
    const seen = new Map();
    let trapped = false;
    let sentinels = 0;
    let labelledHidden = 0;
    let inlineWithBoxCount = 0;
    let skipTarget = null;

    for (let index = 0; index < options.maxStops; index += 1) {
      await page.keyboard.press('Tab');
      let info = await page.evaluate(`(${DESCRIBE})(document.activeElement)`);
      if (info && (info.offscreen || info.zeroSize)) {
        // A skip link or a panel can slide into view on focus. Judge it after the
        // transition, not at the instant Tab landed.
        await page.waitForTimeout(320);
        const settled = await page.evaluate(`(${DESCRIBE})(document.activeElement)`);
        if (settled && settled.selector === info.selector && !settled.offscreen && !settled.zeroSize) {
          info = settled;
        }
      }
      if (!info) {
        stops.push({ order: index + 1, end: true });
        break;
      }
      // A trap means the same control came back, not merely the same CSS path: two
      // sibling lists can produce an identical path for different buttons.
      const stopKey = `${info.selector}|${info.name}|${info.rect.x},${info.rect.y}`;
      if (seen.has(stopKey)) {
        const first = seen.get(stopKey);
        const previous = stops[stops.length - 1];
        const didNotMove = previous && !previous.end && previous.selector === info.selector
          && previous.name === info.name
          && previous.rect.x === info.rect.x && previous.rect.y === info.rect.y;
        if (didNotMove) {
          // Tab did not move focus at all. On a page whose tab order has run out, focus can
          // stay where it is; that is the end of the sequence, not a trap.
          findings.push({
            level: 'warning',
            rule: 'tab-stopped',
            message: `Tab did not move focus after stop ${index}. Either the page has run out of focusable controls, or a script is holding focus on this control; the run stopped here. Worth one manual Tab to tell which.`,
            selector: info.selector,
          });
          stops.push({ order: index + 1, ...info, repeated: true });
          break;
        }
        findings.push({
          level: 'error',
          rule: 'focus-trap',
          message: `Tab cycled back to this control after ${index - first} stops, so focus is looping inside a ${index - first}-control cycle. Anything outside the loop cannot be reached from the keyboard.`,
          selector: info.selector,
        });
        trapped = true;
        stops.push({ order: index + 1, ...info, repeated: true });
        break;
      }
      seen.set(stopKey, index);

      const styles = await page.evaluate(`(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        el.setAttribute('data-focus-audit-target', '1');
        const read = (node) => {
          const style = getComputedStyle(node);
          return [style.outlineStyle, style.outlineWidth, style.outlineColor, style.boxShadow, style.backgroundColor, style.borderColor, style.color].join('|');
        };
        // A visually hidden input inside a styled label is a normal pattern: the label is what
        // the user sees, so read the label too.
        const label = el.closest('label') || (el.labels && el.labels[0]) || null;
        const focused = read(el);
        const labelFocused = label ? read(label) : null;
        el.blur();
        const blurred = read(el);
        const labelBlurred = label ? read(label) : null;
        el.focus();
        el.removeAttribute('data-focus-audit-target');
        return { focused, blurred, labelFocused, labelBlurred };
      })()`);

      const visibleFocus = styles ? styles.focused !== styles.blurred : null;
      const labelVisibleFocus = styles && styles.labelFocused !== null ? styles.labelFocused !== styles.labelBlurred : null;
      if (index === 0 && info.isSkipLink) {
        skipTarget = await page.evaluate(`(() => {
          const link = document.activeElement;
          if (!link || link.tagName !== 'A') return null;
          const id = (link.getAttribute('href') || '').slice(1);
          const node = id ? document.getElementById(id) : null;
          if (!node) return null;
          return { id, main: node.tagName === 'MAIN' || node.getAttribute('role') === 'main' || node.hasAttribute('tabindex') };
        })()`);
      }
      const invisible = info.zeroSize || info.offscreen || info.visibility === 'hidden' || Number(info.opacity) === 0 || info.display === 'none';
      // Focus-trap libraries park an empty, zero-size div in the tab order to notice when
      // focus leaves. That is deliberate machinery, not a control the user meets.
      const sentinel = invisible && info.zeroSize && !info.name && info.childCount === 0;
      const hiddenInLabel = invisible && !sentinel && labelVisibleFocus === true;
      // An inline anchor wrapping a block child reports a 0x0 box, but the browser draws the
      // focus ring around the child, so the user does see it.
      const inlineWithBox = invisible && !sentinel && !hiddenInLabel && info.zeroSize && Boolean(info.childBox);
      stops.push({ order: index + 1, ...info, visibleFocus, sentinel, hiddenInLabel, inlineWithBox });

      if (sentinel) {
        sentinels += 1;
      } else if (hiddenInLabel) {
        labelledHidden += 1;
      } else if (inlineWithBox) {
        inlineWithBoxCount += 1;
      } else if (invisible) {
        findings.push({
          level: 'error',
          rule: 'invisible-focus',
          message: `Focus lands on a control that cannot be seen (${info.zeroSize ? 'zero size' : info.offscreen ? 'moved off-screen' : 'hidden or transparent'}). A keyboard user loses the cursor here.`,
          selector: info.selector,
        });
      } else if (visibleFocus === false) {
        findings.push({
          level: 'warning',
          rule: 'no-focus-indicator',
          message: 'No change in outline, shadow, border or background was detected while focused. This is a heuristic: custom indicators built from pseudo-elements can be missed.',
          selector: info.selector,
        });
      }
      if (Number(info.tabindex) > 0) {
        findings.push({
          level: 'warning',
          rule: 'positive-tabindex',
          message: `tabindex="${info.tabindex}" forces this control out of document order, so the focus order no longer matches the page.`,
          selector: info.selector,
        });
      }
    }

    // Skip link: the first stop should jump to the main content.
    const first = stops.find((stop) => !stop.end);
    if (first && first.isSkipLink) {
      if (!skipTarget) {
        findings.push({ level: 'warning', rule: 'skip-link-target', message: 'The first focusable element is an in-page link, but its target is missing or not focusable.', selector: first.selector });
      }
    } else if (first) {
      findings.push({
        level: 'warning',
        rule: 'skip-link-missing',
        message: `The first Tab stop is "${first.name || first.tag}", not a skip link, so keyboard users must pass every navigation item on every page.`,
        selector: first.selector,
      });
    }

    const uniqueStops = stops.filter((stop) => !stop.end).length;
    if (!trapped && uniqueStops < totalFocusable) {
      findings.push({
        level: 'info',
        rule: 'not-all-reached',
        message: `${totalFocusable} focusable elements were found in the document, and the run reached ${uniqueStops}. Raise --max-stops, or check whether the rest are hidden behind other content.`,
      });
    }
    if (inlineWithBoxCount > 0) {
      findings.push({
        level: 'info',
        rule: 'inline-wrapper-focus',
        message: `${inlineWithBoxCount} focusable element${inlineWithBoxCount === 1 ? '' : 's'} reported a 0x0 box but wrap visible content (an inline anchor around a block, common in navigation). The browser draws the focus ring around that content, so this is not a lost cursor.`,
      });
    }
    if (labelledHidden > 0) {
      findings.push({
        level: 'info',
        rule: 'labelled-hidden-input',
        message: `${labelledHidden} control${labelledHidden === 1 ? '' : 's'} hidden on purpose (a radio or checkbox inside a styled label) put focus on a label that does show it, so the user can see where focus is. Not reported as a lost cursor.`,
      });
    }
    if (sentinels > 0) {
      findings.push({
        level: 'info',
        rule: 'focus-sentinels',
        message: `${sentinels} empty, zero-size focusable element${sentinels === 1 ? '' : 's'} found. This is the sentinel pattern focus-trap libraries use to notice focus leaving a dialog, so it is counted and not reported as a lost cursor.`,
      });
    }
    if (iframes > 0) {
      findings.push({ level: 'info', rule: 'iframes-not-audited', message: `${iframes} iframe(s) on the page were not tabbed into; focus inside frames is outside this version's scope.` });
    }
    if (status && status >= 400) {
      findings.push({ level: 'error', rule: 'page-status', message: `The page answered with HTTP ${status}.` });
    }

    // Reading order: in a right-to-left page the tab order should run right to left in a row,
    // and the other way round for a left-to-right page. A row that runs the other way is a
    // layout flip (row-reverse, float, absolute positioning) that keyboard users meet backwards.
    const laidOut = stops.filter((stop) => !stop.end && stop.rect.width > 0 && stop.rect.x >= 0 && stop.dir);
    const runs = [];
    let run = [];
    for (const stop of laidOut) {
      const previous = run[run.length - 1];
      if (previous && Math.abs(stop.rect.y - previous.rect.y) <= 10 && stop.dir === previous.dir) {
        run.push(stop);
      } else {
        if (run.length) runs.push(run);
        run = [stop];
      }
    }
    if (run.length) runs.push(run);

    for (const row of runs) {
      if (row.length < 3) continue;
      const direction = row[0].dir;
      const xs = row.map((stop) => stop.rect.x);
      const leftToRight = xs.every((x, index) => index === 0 || x > xs[index - 1] + 4);
      const rightToLeft = xs.every((x, index) => index === 0 || x < xs[index - 1] - 4);
      const reversed = (direction === 'rtl' && leftToRight) || (direction === 'ltr' && rightToLeft);
      if (!reversed) continue;
      findings.push({
        level: 'warning',
        rule: 'reading-order-reversed',
        message: `${row.length} controls in one row of this ${direction === 'rtl' ? 'right-to-left' : 'left-to-right'} page are tabbed ${leftToRight ? 'left to right' : 'right to left'}, against the reading direction. Keyboard users meet the row backwards, and screen readers announce it in the opposite order to the layout.`,
        selector: row[0].selector,
        selectors: row.map((stop) => stop.selector),
      });
    }

    const firstStop = stops.find((stop) => !stop.end);
    if (pageDir === 'rtl' && firstStop && firstStop.isSkipLink && firstStop.rect.x >= 0 && firstStop.rect.x < 48) {
      findings.push({
        level: 'warning',
        rule: 'rtl-skip-link-side',
        message: 'The skip link sits on the left edge of a right-to-left page, so it appears at the end of the line instead of the start. In RTL it belongs on the right.',
        selector: firstStop.selector,
      });
    }

    const merged = [];
    const grouped = new Map();
    for (const finding of findings) {
      if (finding.rule === 'no-focus-indicator' || finding.rule === 'positive-tabindex') {
        if (!grouped.has(finding.rule)) {
          const group = { ...finding, selectors: [] };
          grouped.set(finding.rule, group);
          merged.push(group);
        }
        grouped.get(finding.rule).selectors.push(finding.selector);
      } else {
        merged.push(finding);
      }
    }
    for (const group of grouped.values()) {
      group.selector = group.selectors[0];
      group.message = group.rule === 'no-focus-indicator'
        ? `${group.selectors.length} control${group.selectors.length === 1 ? '' : 's'} showed no change in outline, shadow, border or background when focused. Heuristic: an indicator drawn with pseudo-elements can be missed.`
        : `${group.selectors.length} control${group.selectors.length === 1 ? '' : 's'} use a positive tabindex, which forces them out of document order.`;
    }
    findings.length = 0;
    findings.push(...merged);

    const needsShot = stops.some((stop) => !stop.end && !stop.sentinel && !stop.hiddenInLabel && !stop.inlineWithBox
      && (stop.repeated || stop.zeroSize || stop.offscreen || stop.visibleFocus === false || Number(stop.tabindex) > 0));
    let shot = null;
    if (options.shot !== false && needsShot) {
      try {
        const size = await page.evaluate(() => ({
          width: document.documentElement.clientWidth,
          height: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0, window.innerHeight),
        }));
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(60);
        const buffer = await page.screenshot({ fullPage: true, type: 'png' });
        shot = { dataUrl: 'data:image/png;base64,' + buffer.toString('base64'), width: size.width, height: size.height };
      } catch (error) {
        shot = null;
      }
    }

    return {
      tool: 'focus-audit',
      version: '1.7.0',
      url,
      startedAt,
      finishedAt: new Date().toISOString(),
      status,
      totalFocusable,
      stops,
      findings,
      consoleErrors,
      shot,
      summary: {
        stops: uniqueStops,
        errors: findings.filter((f) => f.level === 'error').length,
        warnings: findings.filter((f) => f.level === 'warning').length,
        info: findings.filter((f) => f.level === 'info').length,
      },
    };
  } finally {
    await browser.close();
  }
}

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderHtml(result) {
  const rows = result.stops.map((stop) => {
    if (stop.end) return `<tr class="end"><td>${stop.order}</td><td colspan="4">End of document: focus left the page</td></tr>`;
    const flags = [];
    if (stop.repeated) flags.push('<span class="tag err">repeat</span>');
    if (stop.sentinel) flags.push('<span class="tag info">sentinel</span>');
    else if (stop.hiddenInLabel) flags.push('<span class="tag info">label shows focus</span>');
    else if (stop.inlineWithBox) flags.push('<span class="tag info">inline wrapper</span>');
    else if (stop.zeroSize || stop.offscreen) flags.push('<span class="tag err">invisible</span>');
    if (stop.visibleFocus === false) flags.push('<span class="tag warn">no indicator</span>');
    if (Number(stop.tabindex) > 0) flags.push('<span class="tag warn">tabindex</span>');
    if (!stop.inViewport) flags.push('<span class="tag info">off-screen</span>');
    return `<tr>
      <td class="n">${stop.order}</td>
      <td><code>${escapeHtml(stop.selector)}</code></td>
      <td>${escapeHtml(stop.name || '—')}</td>
      <td class="meta">${escapeHtml(stop.tag)}${stop.type && stop.type !== stop.tag ? ':' + escapeHtml(stop.type) : ''}${stop.role ? ' · ' + escapeHtml(stop.role) : ''}</td>
      <td>${flags.join(' ') || '<span class="tag ok">ok</span>'}</td>
    </tr>`;
  }).join('\n');

  const findings = result.findings.map((finding) => `<li class="finding ${finding.level}${finding.known ? ' known' : ''}">
      <p class="rule">${escapeHtml(finding.rule)}${finding.known ? ' <span class="known-tag">known</span>' : ''}</p>
      <p>${escapeHtml(finding.message)}</p>
      ${finding.selectors
        ? `<p class="sel">${finding.selectors.slice(0, 6).map((selector) => `<code>${escapeHtml(selector)}</code>`).join(' ')}${finding.selectors.length > 6 ? ` <span>+${finding.selectors.length - 6} more</span>` : ''}</p>`
        : finding.selector ? `<p class="sel"><code>${escapeHtml(finding.selector)}</code></p>` : ''}
    </li>`).join('\n');

  const marked = result.stops.filter((stop) => !stop.end && !stop.sentinel && !stop.hiddenInLabel && !stop.inlineWithBox && (stop.repeated || stop.zeroSize || stop.offscreen || stop.visibleFocus === false || Number(stop.tabindex) > 0));
  let shotBlock = '';
  if (result.shot && marked.length) {
    const { width: shotW, height: shotH } = result.shot;
    const pct = (value, total) => Math.min(100, Math.max(0, (value / total) * 100)).toFixed(3);
    const markers = marked.map((stop, index) => {
      const warn = !(stop.repeated || stop.zeroSize || stop.offscreen);
      const invisible = stop.zeroSize || stop.offscreen;
      const top = Math.max(0.8, Math.min(98, ((stop.rect.y + (stop.scrollY || 0)) / shotH) * 100)).toFixed(3);
      if (invisible) {
        // The control has no box on the page (moved off-screen or collapsed), so pin a
        // chip to the left edge at its vertical position instead of drawing a box.
        return `<span class="mk off" style="left:0.4%;top:${top}%;width:18px;height:18px"><b>${index + 1}</b></span>`;
      }
      const left = pct(stop.rect.x, shotW);
      const width = pct(Math.max(stop.rect.width, 10), shotW);
      const height = pct(Math.max(stop.rect.height, 10), shotH);
      return `<span class="mk${warn ? ' warn' : ''}" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%"><b>${index + 1}</b></span>`;
    }).join('');
    const legend = marked.map((stop, index) => {
      const warn = !(stop.repeated || stop.zeroSize || stop.offscreen);
      const issues = [];
      if (stop.repeated) issues.push('focus loops back here');
      if (stop.zeroSize || stop.offscreen) issues.push('cannot be seen');
      if (stop.visibleFocus === false) issues.push('no visible focus style');
      if (Number(stop.tabindex) > 0) issues.push('tabindex=' + stop.tabindex);
      return `<li><span class="num${warn ? ' warn' : ''}">${index + 1}</span><span><strong>${escapeHtml(stop.name || stop.tag)}</strong> <code>${escapeHtml(stop.selector)}</code> — ${escapeHtml(issues.join(', '))}</span></li>`;
    }).join('');
    shotBlock = `
  <h2>Where it breaks</h2>
  <p class="sub">The page as it loaded, with every problem marked. The numbers match the list under the picture.</p>
  <figure class="shot">
    <img alt="Screenshot of ${escapeHtml(result.url)} with ${marked.length} keyboard focus problems marked" src="${result.shot.dataUrl}">
    ${markers}
  </figure>
  <ol class="legend">${legend}</ol>`;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Focus audit — ${escapeHtml(result.url)}</title>
<style>
  :root{color-scheme:light;--ink:#12222e;--dim:#4c6373;--rule:#c9d6de;--paper:#f4f7f9;--panel:#fff;--blue:#1b4f8a;--red:#a5231b;--amber:#8a5b06;--green:#1f6b43;background:var(--paper);color:var(--ink);font:16px/1.55 system-ui,-apple-system,sans-serif}
  *{box-sizing:border-box}body{margin:0}
  main{max-width:1080px;margin:auto;padding:26px clamp(16px,4vw,40px) 50px}
  h1{font-size:clamp(1.7rem,3.6vw,2.5rem);letter-spacing:-.04em;line-height:1.1;margin:0 0 4px}
  h2{font-size:1.2rem;letter-spacing:-.02em;margin:26px 0 10px}
  .url{font:.8rem ui-monospace,Consolas,monospace;color:var(--dim);overflow-wrap:anywhere;margin:0 0 18px}
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:9px}
  .card{background:var(--panel);border:1px solid var(--rule);border-radius:9px;padding:10px 12px}
  .card b{display:block;font-size:1.5rem;line-height:1.1}
  .card span{font-size:.74rem;letter-spacing:.06em;text-transform:uppercase;color:var(--dim)}
  .card.err b{color:var(--red)}.card.warn b{color:var(--amber)}
  ul.findings{list-style:none;margin:0;padding:0;display:grid;gap:8px}
  .finding{background:var(--panel);border:1px solid var(--rule);border-left-width:4px;border-radius:8px;padding:9px 12px}
  .finding.error{border-left-color:var(--red)}.finding.warning{border-left-color:var(--amber)}.finding.info{border-left-color:var(--blue)}
  .finding p{margin:0 0 2px}.finding .rule{font:.68rem ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dim)}
  .finding .sel{font-size:.78rem;color:var(--dim);display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
  .finding .sel code{background:#eef3f6;border:1px solid var(--rule);border-radius:3px;padding:1px 4px;font-size:.74rem}
  table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--rule);border-radius:9px;overflow:hidden;font-size:.86rem}
  th,td{text-align:left;padding:7px 9px;border-bottom:1px solid var(--rule);vertical-align:top}
  th{font:.68rem ui-monospace,monospace;letter-spacing:.07em;text-transform:uppercase;color:var(--dim);background:#eef3f6}
  tr:last-child td{border-bottom:0}
  td.n{font-weight:700;color:var(--dim);width:34px}
  td.meta{color:var(--dim);font-size:.8rem;white-space:nowrap}
  code{font:.82rem ui-monospace,Consolas,monospace;overflow-wrap:anywhere}
  .tag{display:inline-block;font:.64rem ui-monospace,monospace;letter-spacing:.05em;text-transform:uppercase;padding:2px 5px;border-radius:3px;margin-right:3px}
  .tag.err{background:#f6d5d1;color:#6c130d}.tag.warn{background:#f8e6c2;color:#6a4404}.tag.info{background:#dbe7f4;color:#123c66}.tag.ok{background:#d5ecdf;color:#145033}
  tr.end td{color:var(--dim);font-style:italic}
  p.sub{color:var(--dim);margin:-2px 0 12px}
  figure.shot{position:relative;margin:0 0 14px;border:1px solid var(--rule);border-radius:10px;overflow:hidden;background:#fff;line-height:0}
  figure.shot img{display:block;width:100%;height:auto}
  .mk{position:absolute;box-sizing:border-box;border:2px solid var(--red);border-radius:3px;background:rgba(200,30,20,.10)}
  .mk.warn{border-color:var(--amber);background:rgba(190,120,0,.10)}
  .mk b{position:absolute;top:-10px;left:-10px;display:block;width:18px;height:18px;border-radius:50%;background:var(--red);color:#fff;font:700 11px/18px ui-monospace,monospace;text-align:center}
  .mk.warn b{background:var(--amber)}
  .mk.off{border-style:dashed;border-radius:50%;background:rgba(200,30,20,.16)}
  ol.legend{list-style:none;margin:0 0 4px;padding:0;display:grid;gap:6px;font-size:.85rem}
  ol.legend li{display:flex;gap:8px;align-items:baseline}
  ol.legend .num{display:block;width:18px;height:18px;border-radius:50%;background:var(--red);color:#fff;font:700 11px/18px ui-monospace,monospace;text-align:center;flex:none}
  ol.legend .num.warn{background:var(--amber)}
  footer{margin-top:26px;font-size:.78rem;color:var(--dim)}
</style>
</head>
<body>
<main>
  <h1>Focus audit</h1>
  <p class="url">${escapeHtml(result.url)} · ${escapeHtml(result.finishedAt.replace('T', ' ').slice(0, 19))} UTC · focus-audit ${escapeHtml(result.version)}</p>
  <div class="cards">
    <div class="card"><span>Tab stops</span><b>${result.summary.stops}</b></div>
    <div class="card err"><span>Errors</span><b>${result.summary.errors}</b></div>
    <div class="card warn"><span>Warnings</span><b>${result.summary.warnings}</b></div>
    <div class="card"><span>Focusable</span><b>${result.totalFocusable}</b></div>
  </div>
  <h2>Findings</h2>
  ${result.findings.length ? `<ul class="findings">${findings}</ul>` : '<p>No findings.</p>'}
  ${shotBlock}
  <h2>Focus order</h2>
  <table>
    <thead><tr><th scope="col">#</th><th scope="col">Element</th><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Flags</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5">No stops recorded.</td></tr>'}</tbody>
  </table>
  <footer>Generated by focus-audit. Tab order is what this browser met on this load; dynamic content can differ. Focus indicators are judged by a style comparison, which can miss indicators drawn with pseudo-elements.</footer>
</main>
</body>
</html>`;
}

function findingKey(finding) {
  const message = String(finding.message || '').replace(/[0-9]+/g, '#');
  const selector = finding.selector || (finding.selectors || []).join('|');
  return `${finding.level}:${finding.rule}:${selector}:${message}`;
}

function applyBaseline(result, baseline) {
  const known = new Set(baseline.findings || []);
  for (const finding of result.findings) {
    finding.key = findingKey(finding);
    finding.known = known.has(finding.key);
  }
  const pick = (level, isKnown) => result.findings.filter((finding) => finding.level === level && Boolean(finding.known) === isKnown).length;
  result.summary.knownErrors = pick('error', true);
  result.summary.newErrors = pick('error', false);
  result.summary.knownWarnings = pick('warning', true);
  result.summary.newWarnings = pick('warning', false);
  result.baselineApplied = true;
  return result;
}

function printSummary(result, quiet) {
  const lines = [];
  lines.push(`Focus audit: ${result.url}`);
  const errors = result.baselineApplied ? `${result.summary.errors} (${result.summary.newErrors} new)` : `${result.summary.errors}`;
  const warnings = result.baselineApplied ? `${result.summary.warnings} (${result.summary.newWarnings} new)` : `${result.summary.warnings}`;
  lines.push(`  stops: ${result.summary.stops} · focusable in DOM: ${result.totalFocusable} · errors: ${errors} · warnings: ${warnings}`);
  if (!quiet) {
    for (const stop of result.stops) {
      if (stop.end) { lines.push(`  ${String(stop.order).padStart(2)}. (end of document)`); continue; }
      const flags = [];
      if (stop.repeated) flags.push('repeat');
      if ((stop.zeroSize || stop.offscreen) && !stop.sentinel && !stop.hiddenInLabel && !stop.inlineWithBox) flags.push('invisible');
      if (stop.inlineWithBox) flags.push('inline wrapper');
      if (stop.visibleFocus === false) flags.push('no indicator');
      if (Number(stop.tabindex) > 0) flags.push(`tabindex=${stop.tabindex}`);
      lines.push(`  ${String(stop.order).padStart(2)}. ${stop.name || stop.tag} — ${stop.selector}${flags.length ? ' [' + flags.join(', ') + ']' : ''}`);
    }
  }
  for (const finding of result.findings) lines.push(`  ${finding.known ? '[known] ' : ''}${finding.level.toUpperCase()} ${finding.rule}: ${finding.message}`);
  console.log(lines.join('\n'));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) { console.log(HELP); process.exit(0); }
  if (!options.url) { console.log(HELP); process.exit(2); }
  const url = options.url.startsWith('http') || options.url.startsWith('file:') ? options.url : pathToFileURL(options.url).href;
  const result = await audit(url, options);
  if (options.baseline) {
    const baseline = JSON.parse(await readFile(options.baseline, 'utf8'));
    applyBaseline(result, baseline);
  }
  printSummary(result, options.quiet);
  if (options.saveBaseline) {
    const keys = result.findings.map((finding) => finding.key || findingKey(finding));
    const payload = { tool: 'focus-audit', version: '1.7.0', url: result.url, generated: new Date().toISOString(), findings: keys };
    await writeFile(options.saveBaseline, JSON.stringify(payload, null, 2) + '\n');
  }
  if (options.json) await writeFile(options.json, JSON.stringify({ ...result, shot: undefined }, null, 2) + '\n');
  if (options.html) await writeFile(options.html, renderHtml(result));
  const errors = result.baselineApplied ? result.summary.newErrors : result.summary.errors;
  const warnings = result.baselineApplied ? result.summary.newWarnings : result.summary.warnings;
  const failed = options.failOn === 'none' ? false
    : options.failOn === 'warning' ? errors + warnings > 0
      : errors > 0;
  process.exit(failed ? 1 : 0);
}

main().catch((error) => { console.error(`focus-audit: ${error.message}`); process.exit(2); });
