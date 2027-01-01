/**
 * Tests the pull request comment step: the markdown it builds, and the GitHub
 * API calls it makes (create, then update in place, against a fake API server).
 *
 * Run with: node --test test-comment.mjs
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { buildComment, postOrUpdate, MARKER } from './scripts/pr-comment.mjs';

const brokenReport = {
  url: 'https://example.com',
  summary: { errors: 2, warnings: 3, stops: 10 },
  findings: [
    { level: 'error', rule: 'invisible-focus', selector: 'main > p > a', message: 'Focus lands on a control that cannot be seen.' },
    { level: 'error', rule: 'focus-trap', selector: '#trap-a', message: 'Tab cycled back to this control after 2 stops.' },
    { level: 'warning', rule: 'positive-tabindex', selector: '#first', message: '2 controls use a positive tabindex.' },
    { level: 'warning', rule: 'no-focus-indicator', selector: '#first', message: '8 controls showed no change when focused.' },
    { level: 'warning', rule: 'skip-link-missing', selector: '#first', message: 'The first Tab stop is not a skip link.' },
  ],
};

const cleanReport = {
  url: 'https://example.com/ok',
  summary: { errors: 0, warnings: 0, stops: 8 },
  findings: [],
};

describe('comment body', () => {
  test('carries a marker that survives GitHub storage, so the next run updates it', () => {
    const body = buildComment(brokenReport);
    assert.ok(body.startsWith(MARKER));
    assert.match(body, /Focus Audit checks focus order/);
    // GitHub strips HTML comments from stored bodies, so the body must still be
    // recognizable without them.
    const stored = body.replace(/<!--[\s\S]*?-->/g, '');
    assert.ok(stored.includes(MARKER));
    assert.ok(stored.includes('Focus Audit checks focus order'));
  });

  test('states the counts, the rules and the selectors', () => {
    const body = buildComment(brokenReport, { runUrl: 'https://github.com/o/r/actions/runs/1' });
    assert.match(body, /\*\*2 errors · 3 warnings\*\*/);
    assert.match(body, /\| Error \| Focus trap \| `#trap-a` \|/);
    assert.match(body, /\| Warning \| Positive tabindex \| `#first` \|/);
    assert.match(body, /\[workflow run\]\(https:\/\/github\.com\/o\/r\/actions\/runs\/1\)/);
    assert.match(body, /style comparison/);
  });

  test('a clean page says so instead of showing an empty table', () => {
    const body = buildComment(cleanReport);
    assert.match(body, /No keyboard focus problems found/);
    assert.doesNotMatch(body, /\| Level \| Rule \|/);
  });

  test('escapes pipes so a selector cannot break the table', () => {
    const body = buildComment({
      url: 'https://example.com',
      summary: { errors: 1, warnings: 0, stops: 1 },
      findings: [{ level: 'error', rule: 'focus-trap', selector: 'a[title="x|y"]', message: 'looped' }],
    });
    assert.match(body, /a\[title="x\\\|y"\]/);
  });
});

describe('posting to the GitHub API', () => {
  let server;
  let base;
  const calls = [];
  let comments = [];

  before(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        calls.push({ method: req.method, url: req.url, body });
        res.setHeader('content-type', 'application/json');
        if (req.method === 'GET' && req.url.includes('/issues/7/comments')) {
          res.end(JSON.stringify(comments));
          return;
        }
        if (req.method === 'POST' && req.url.endsWith('/issues/7/comments')) {
          const created = { id: 101, html_url: 'https://github.com/o/r/pull/7#issuecomment-101', body: JSON.parse(body).body };
          comments = [created];
          res.end(JSON.stringify(created));
          return;
        }
        if (req.method === 'PATCH' && req.url.includes('/issues/comments/101')) {
          const updated = { id: 101, html_url: 'https://github.com/o/r/pull/7#issuecomment-101', body: JSON.parse(body).body };
          comments = [updated];
          res.end(JSON.stringify(updated));
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ message: 'not found' }));
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test('creates a comment the first time', async () => {
    const result = await postOrUpdate({
      token: 'test-token', repo: 'o/r', pr: 7, body: buildComment(brokenReport), apiUrl: base,
    });
    assert.equal(result.action, 'created');
    assert.equal(result.id, 101);
    const post = calls.find((call) => call.method === 'POST');
    assert.ok(post, 'POST happened');
    assert.match(JSON.parse(post.body).body, /Keyboard focus audit/);
  });

  test('finds its previous comment even after GitHub strips HTML comments', async () => {
    comments = comments.map((comment) => ({
      ...comment,
      body: comment.body.replace(/<!--[\s\S]*?-->/g, ''),
    }));
  });

  test('updates the same comment on the next run instead of adding another', async () => {
    const result = await postOrUpdate({
      token: 'test-token', repo: 'o/r', pr: 7, body: buildComment(cleanReport), apiUrl: base,
    });
    assert.equal(result.action, 'updated');
    const patches = calls.filter((call) => call.method === 'PATCH');
    assert.equal(patches.length, 1);
    assert.match(JSON.parse(patches[0].body).body, /No keyboard focus problems found/);
    assert.equal(calls.filter((call) => call.method === 'POST').length, 1, 'no second POST');
  });

  test('a rejected token fails loudly instead of pretending it posted', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'fa-comment-'));
    const reportPath = path.join(dir, 'report.json');
    await writeFile(reportPath, JSON.stringify(brokenReport));
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, ['scripts/pr-comment.mjs'], {
      env: {
        ...process.env,
        GITHUB_TOKEN: 'bad', GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '999',
        REPORT_JSON: reportPath, GITHUB_API_URL: base,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(code, 1);
    assert.match(stderr, /could not comment on the pull request/);
    assert.ok(await readFile(reportPath, 'utf8'), 'report still readable');
  });

  test('DRY_RUN prints the body and posts nothing', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'fa-comment-'));
    const reportPath = path.join(dir, 'report.json');
    await writeFile(reportPath, JSON.stringify(cleanReport));
    const { spawn } = await import('node:child_process');
    const before = calls.length;
    const child = spawn(process.execPath, ['scripts/pr-comment.mjs'], {
      env: { ...process.env, DRY_RUN: '1', REPORT_JSON: reportPath, GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '7' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d; });
    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(code, 0);
    assert.match(stdout, /Keyboard focus audit/);
    assert.equal(calls.length, before, 'no API call');
  });
});
