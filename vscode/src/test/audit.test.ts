import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportLines, findingLineNumbers, AuditResult } from '../audit';

const clean: AuditResult = {
  url: 'https://example.com/ok',
  version: '1.5.1',
  summary: { stops: 8, errors: 0, warnings: 0, info: 0 },
  totalFocusable: 8,
  findings: [],
  stops: [],
};

const broken: AuditResult = {
  url: 'https://example.com/bad',
  version: '1.5.1',
  summary: { stops: 10, errors: 2, warnings: 1, info: 0 },
  totalFocusable: 12,
  findings: [
    { level: 'error', rule: 'focus-trap', message: 'Tab cycled back to this control after 2 stops.', selector: '#trap-a' },
    { level: 'error', rule: 'invisible-focus', message: 'Focus lands on a control that cannot be seen.', selector: 'main > p > a' },
    { level: 'warning', rule: 'positive-tabindex', message: '2 controls use a positive tabindex.', selector: '#first', selectors: ['#first', '#later'] },
  ],
  stops: [],
};

test('a clean page says so in one line', () => {
  const lines = reportLines(clean);
  assert.match(lines[0], /^Focus audit: https:\/\/example\.com\/ok$/);
  assert.match(lines[1], /8 tab stops/);
  assert.ok(lines.includes('No focus problems found on this load.'));
  assert.deepEqual(findingLineNumbers(clean), []);
});

test('one line per finding, in the order the tool reported them', () => {
  const lines = reportLines(broken);
  assert.equal(lines.length, 3 + broken.findings.length);
  assert.match(lines[3], /^focus-trap \[#trap-a\]: Tab cycled back/);
  assert.match(lines[4], /^invisible-focus \[main > p > a\]/);
  assert.match(lines[5], /positive-tabindex \[#first #later\]/);
});

test('the line numbers point at the finding lines, not the header', () => {
  const lines = reportLines(broken);
  const numbers = findingLineNumbers(broken);
  assert.deepEqual(numbers, [3, 4, 5]);
  for (const [index, number] of numbers.entries()) {
    assert.ok(lines[number].includes(broken.findings[index].rule));
  }
});
