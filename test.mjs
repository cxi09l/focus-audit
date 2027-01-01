import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = import.meta.dirname;
const cli = path.join(root, 'focus-audit.mjs');

function run(args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: root });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

async function audit(fixture, extra = []) {
  const dir = await mkdtemp(path.join(tmpdir(), 'focus-audit-'));
  const json = path.join(dir, 'report.json');
  const html = path.join(dir, 'report.html');
  const result = run([path.join('fixtures', fixture), '--json', json, '--html', html, ...extra]);
  const report = JSON.parse(await readFile(json, 'utf8'));
  return { ...result, report, html: await readFile(html, 'utf8') };
}

const rules = (report) => report.findings.map((finding) => finding.rule);

test('a well-built page passes with a skip link and a complete order', async () => {
  const { code, report } = await audit('good.html');
  assert.equal(code, 0);
  assert.equal(report.summary.errors, 0);
  assert.equal(report.summary.warnings, 0);
  assert.equal(report.summary.stops, 8);
  assert.equal(report.totalFocusable, 8);
  assert.equal(report.stops[0].isSkipLink, true);
  assert.equal(report.stops[0].name, 'Skip to main content');
  assert.deepEqual(report.stops.slice(0, 8).map((stop) => stop.tag), ['a', 'a', 'a', 'button', 'a', 'input', 'button', 'a']);
});

test('a broken page reports the trap, the invisible stop, the missing skip link and the tabindex override', async () => {
  const { code, report } = await audit('bad.html');
  assert.equal(code, 1);
  const found = rules(report);
  for (const rule of ['focus-trap', 'invisible-focus', 'skip-link-missing', 'positive-tabindex', 'no-focus-indicator']) {
    assert.ok(found.includes(rule), `expected ${rule} in ${found.join(', ')}`);
  }
  assert.equal(report.summary.errors, 2);
  const tabindex = report.findings.find((finding) => finding.rule === 'positive-tabindex');
  assert.deepEqual(tabindex.selectors, ['#first', '#later']);
  const indicators = report.findings.find((finding) => finding.rule === 'no-focus-indicator');
  assert.equal(indicators.selectors.length, 8);
  const names = report.stops.map((stop) => stop.name);
  assert.ok(names.indexOf('Filter') < names.indexOf('Dashboard'), 'tabindex=1 pulled Filter ahead of the nav');
  const trap = report.findings.find((finding) => finding.rule === 'focus-trap');
  assert.match(trap.message, /2-control cycle/);
});

test('a custom focus indicator is not reported as missing', async () => {
  const { code, report } = await audit('custom-focus.html');
  assert.equal(code, 0);
  assert.equal(report.summary.errors, 0);
  assert.equal(report.summary.warnings, 0);
  assert.ok(!rules(report).includes('no-focus-indicator'));
});

test('--fail-on decides what breaks a build', async () => {
  const warnings = await audit('warnings.html');
  assert.equal(warnings.code, 0, 'warnings do not fail by default');
  assert.equal(warnings.report.summary.errors, 0);
  assert.ok(warnings.report.summary.warnings >= 2);
  assert.ok(rules(warnings.report).includes('skip-link-missing'));

  const strict = await audit('warnings.html', ['--fail-on', 'warning']);
  assert.equal(strict.code, 1);

  const off = await audit('bad.html', ['--fail-on', 'none']);
  assert.equal(off.code, 0);
});

test('the JSON report is complete and the HTML report is self-contained', async () => {
  const { report, html } = await audit('bad.html');
  for (const key of ['tool', 'version', 'url', 'startedAt', 'finishedAt', 'totalFocusable', 'stops', 'findings', 'summary']) {
    assert.ok(key in report, `missing ${key}`);
  }
  assert.equal(report.tool, 'focus-audit');
  assert.match(report.url, /^file:\/\//);
  assert.ok(html.startsWith('<!doctype html>'));
  assert.match(html, /focus-trap/);
  assert.ok(!/src="https?:/.test(html), 'no remote scripts');
  assert.ok(!/<link\b/.test(html), 'no external stylesheet');
  assert.ok(!/<script\b/.test(html), 'no scripts in the report');
});

test('the HTML report marks each problem on a screenshot of the page', async () => {
  const { code, report, html } = await audit('bad.html');
  assert.equal(code, 1);
  assert.ok(report.shot === undefined, 'the JSON file stays small: no base64 inside');
  assert.match(html, /<h2>Where it breaks<\/h2>/);
  assert.match(html, /src="data:image\/png;base64,/);
  const markers = html.match(/class="mk/g) || [];
  assert.equal(markers.length, 10, 'one marker per problem stop');
  assert.match(html, /<ol class="legend">/);
  assert.match(html, /focus loops back here/, 'the trap marker explains itself');
  assert.match(html, /cannot be seen/, 'the off-screen stop is in the legend');
});

test('--no-shot writes the report without a screenshot', async () => {
  const { code, html } = await audit('bad.html', ['--no-shot']);
  assert.equal(code, 1);
  assert.doesNotMatch(html, /data:image\/png;base64/);
  assert.doesNotMatch(html, /Where it breaks/);
});

test('a clean page gets no marker section at all', async () => {
  const { code, html } = await audit('good.html');
  assert.equal(code, 0);
  assert.doesNotMatch(html, /Where it breaks/);
  assert.doesNotMatch(html, /data:image\/png;base64/, 'no screenshot is taken when there is nothing to mark');
});

test('a right-to-left page with a correct order passes', async () => {
  const { code, report } = await audit('rtl-good.html');
  assert.equal(code, 0);
  assert.equal(report.summary.errors, 0);
  assert.equal(report.summary.warnings, 0, JSON.stringify(report.findings));
  assert.equal(report.stops[0].isSkipLink, true);
  assert.equal(report.stops[0].dir, 'rtl');
});

test('a right-to-left page with a flipped row and a left skip link is reported', async () => {
  const { code, report } = await audit('rtl-bad.html');
  assert.equal(code, 0, 'warnings only, so the default fail-on error passes');
  const rules = report.findings.map((finding) => finding.rule);
  assert.ok(rules.includes('reading-order-reversed'), rules.join(','));
  assert.ok(rules.includes('rtl-skip-link-side'), rules.join(','));
  const order = report.findings.find((finding) => finding.rule === 'reading-order-reversed');
  assert.ok(order.selectors.length >= 3);
  assert.match(order.message, /right-to-left/);
});

test('an LTR page is not flagged for reading order', async () => {
  const { report } = await audit('good.html');
  assert.equal(report.findings.some((finding) => finding.rule === 'reading-order-reversed'), false);
});

test('a skip link that animates into view is not reported as a lost cursor', async () => {
  const { code, report } = await audit('animated.html');
  assert.equal(code, 0);
  assert.equal(report.summary.errors, 0, JSON.stringify(report.findings));
  const skip = report.stops[0];
  assert.equal(skip.isSkipLink, true);
  assert.equal(skip.offscreen, false, 'measured after the transition settled');
});

test('an empty focus sentinel is counted, not reported as an error', async () => {
  const { report } = await audit('animated.html');
  const sentinelStops = report.stops.filter((stop) => stop.sentinel);
  assert.equal(sentinelStops.length, 1);
  assert.equal(report.findings.some((finding) => finding.rule === 'invisible-focus'), false);
  const info = report.findings.find((finding) => finding.rule === 'focus-sentinels');
  assert.ok(info, 'the sentinel is mentioned at info level');
  assert.match(info.message, /focus-trap libraries/);
});

test('two sibling lists with identical selectors are not a focus trap', async () => {
  const { report } = await audit('sibling-lists.html');
  assert.equal(report.findings.some((finding) => finding.rule === 'focus-trap'), false,
    'same CSS path, different controls');
  const first = report.stops.find((stop) => stop.name === 'Alpha');
  const third = report.stops.find((stop) => stop.name === 'Gamma');
  assert.equal(first.selector, third.selector, 'the fixture really does produce the same path');
  assert.notEqual(first.name, third.name);
});

test('a hidden radio inside a label that shows focus is not a lost cursor', async () => {
  const { code, report } = await audit('hidden-radio.html');
  assert.equal(code, 0);
  assert.equal(report.summary.errors, 0, JSON.stringify(report.findings));
  const info = report.findings.find((finding) => finding.rule === 'labelled-hidden-input');
  assert.ok(info, 'the pattern is explained at info level');
  assert.equal(report.stops.some((stop) => stop.hiddenInLabel), true);
  assert.equal(report.findings.some((finding) => finding.rule === 'invisible-focus'), false);
});

test('an inline anchor around an absolutely positioned block is not a lost cursor', async () => {
  const { code, report } = await audit('inline-anchor.html');
  assert.equal(code, 0);
  assert.equal(report.summary.errors, 0, JSON.stringify(report.findings));
  const anchors = report.stops.filter((stop) => stop.inlineWithBox);
  assert.equal(anchors.length, 2);
  assert.ok(anchors[0].childBox.width > 1, 'the child has a real box, which is what the ring follows');
  assert.equal(report.findings.some((finding) => finding.rule === 'invisible-focus'), false);
  const info = report.findings.find((finding) => finding.rule === 'inline-wrapper-focus');
  assert.ok(info, 'the pattern is explained at info level');
});

test('two runs of the same page produce the same order', async () => {
  const first = await audit('good.html');
  const second = await audit('good.html');
  assert.deepEqual(first.report.stops.map((stop) => stop.selector), second.report.stops.map((stop) => stop.selector));
  assert.deepEqual(first.report.stops.map((stop) => stop.name), second.report.stops.map((stop) => stop.name));
});

test('--help explains the tool without a URL', () => {
  const result = run(['--help']);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /Focus Audit/);
  assert.match(result.stdout, /--fail-on/);
});

test('an unknown option fails loudly', () => {
  const result = run(['fixtures/good.html', '--nope']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /Unknown option: --nope/);
});

test('a baseline turns known findings into non-failing ones', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'focus-audit-'));
  const base = path.join(dir, 'baseline.json');
  const first = await audit('bad.html', ['--save-baseline', base]);
  assert.equal(first.code, 1, 'the first run still fails on its own findings');
  const baseline = JSON.parse(await readFile(base, 'utf8'));
  assert.equal(baseline.tool, 'focus-audit');
  assert.ok(baseline.findings.length >= 3, JSON.stringify(baseline.findings));

  const second = await audit('bad.html', ['--baseline', base]);
  assert.equal(second.code, 0, second.stdout);
  assert.equal(second.report.summary.newErrors, 0);
  assert.equal(second.report.summary.knownErrors, second.report.summary.errors);
  assert.match(second.stdout, /\[known\]/);
  assert.match(second.stdout, /new/);
  assert.match(second.html, /known-tag/);
});

test('a baseline does not hide a finding that is new', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'focus-audit-'));
  const base = path.join(dir, 'good-baseline.json');
  const good = await audit('good.html', ['--save-baseline', base]);
  assert.equal(good.code, 0);
  const worse = await audit('bad.html', ['--baseline', base]);
  assert.equal(worse.code, 1, 'a page that got worse still fails');
  assert.ok(worse.report.summary.newErrors > 0);
});
