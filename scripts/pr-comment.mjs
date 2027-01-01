#!/usr/bin/env node
/**
 * Posts the Focus Audit result as a pull request comment.
 *
 * Used by action.yml. Reads the JSON report the CLI wrote, builds a short
 * markdown summary, and either updates its own previous comment (found by a
 * hidden marker) or creates one. No dependencies: global fetch only.
 *
 * Environment:
 *   GITHUB_TOKEN       token with pull-requests: write
 *   GITHUB_REPOSITORY  owner/repo
 *   PR_NUMBER          pull request number
 *   REPORT_JSON        path to the JSON report
 *   RUN_URL            optional link to the workflow run
 *   GITHUB_API_URL     optional API base, for tests
 *   DRY_RUN            set to 1 to print the body without posting
 */

import { readFile } from 'node:fs/promises';

// GitHub strips HTML comments from stored comment bodies, so the marker is the
// heading plus the footer sentence: both are ours, both survive, and neither
// shows up in another bot's comment by accident.
export const MARKER = '## Keyboard focus audit';
export const SIGNATURE = 'Focus Audit checks focus order';

const RULE_LABEL = {
  'focus-trap': 'Focus trap',
  'invisible-focus': 'Invisible focus',
  'no-focus-indicator': 'No focus indicator',
  'positive-tabindex': 'Positive tabindex',
  'skip-link-missing': 'No skip link',
  'not-all-reached': 'Tab order incomplete',
  'iframes-not-audited': 'Iframes skipped',
  'page-status': 'Page problem',
};

function cell(text) {
  return String(text ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim();
}

export function buildComment(report, options = {}) {
  const summary = report.summary || { errors: 0, warnings: 0, stops: 0 };
  const findings = report.findings || [];
  const errors = findings.filter((f) => f.level === 'error');
  const warnings = findings.filter((f) => f.level === 'warning');

  const lines = [MARKER];
  lines.push('');

  if (!errors.length && !warnings.length) {
    lines.push('**No keyboard focus problems found.** '
      + summary.stops + ' tab stops checked on `' + cell(report.url) + '`.');
  } else {
    lines.push('**' + summary.errors + ' error' + (summary.errors === 1 ? '' : 's')
      + ' · ' + summary.warnings + ' warning' + (summary.warnings === 1 ? '' : 's')
      + '** across ' + summary.stops + ' tab stops on `' + cell(report.url) + '`.');
    lines.push('');
    lines.push('| Level | Rule | Where | What |');
    lines.push('| --- | --- | --- | --- |');
    const shown = [...errors, ...warnings].slice(0, 12);
    for (const finding of shown) {
      lines.push('| ' + (finding.level === 'error' ? 'Error' : 'Warning')
        + ' | ' + cell(RULE_LABEL[finding.rule] || finding.rule)
        + ' | `' + cell(finding.selector) + '`'
        + ' | ' + cell(finding.message) + ' |');
    }
    if (errors.length + warnings.length > shown.length) {
      lines.push('');
      lines.push('…and ' + (errors.length + warnings.length - shown.length) + ' more in the full report.');
    }
  }

  const links = [];
  if (options.runUrl) links.push('[workflow run](' + options.runUrl + ')');
  if (options.reportUrl) links.push('[full HTML report](' + options.reportUrl + ')');
  if (links.length) {
    lines.push('');
    lines.push(links.join(' · '));
  }
  lines.push('');
  lines.push('<sub>' + SIGNATURE + ', traps, invisible focus, focus indicators, '
    + 'skip links and positive tabindex. The focus-indicator check is a style comparison, so a '
    + 'warning there is worth a manual Tab.</sub>');
  return lines.join('\n');
}

async function apiFetch(url, init, token) {
  const response = await fetch(url, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: 'Bearer ' + token,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'focus-audit-action',
      'content-type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!response.ok) {
    throw new Error('GitHub API ' + response.status + ' ' + response.statusText + ': '
      + (typeof body === 'string' ? body : JSON.stringify(body)).slice(0, 300));
  }
  return body;
}

export async function postOrUpdate({ token, repo, pr, body, apiUrl = 'https://api.github.com' }) {
  const commentsUrl = apiUrl + '/repos/' + repo + '/issues/' + pr + '/comments';
  const existing = await apiFetch(commentsUrl + '?per_page=100', { method: 'GET' }, token);
  const previous = Array.isArray(existing)
    ? existing.find((comment) => typeof comment.body === 'string'
      && comment.body.includes(MARKER)
      && comment.body.includes(SIGNATURE))
    : null;

  if (previous) {
    const updated = await apiFetch(apiUrl + '/repos/' + repo + '/issues/comments/' + previous.id, {
      method: 'PATCH',
      body: JSON.stringify({ body }),
    }, token);
    return { action: 'updated', id: updated.id, url: updated.html_url };
  }

  const created = await apiFetch(commentsUrl, {
    method: 'POST',
    body: JSON.stringify({ body }),
  }, token);
  return { action: 'created', id: created.id, url: created.html_url };
}

async function main() {
  const env = process.env;
  const reportPath = env.REPORT_JSON || 'focus-report.json';
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  const body = buildComment(report, { runUrl: env.RUN_URL });

  if (env.DRY_RUN === '1') {
    process.stdout.write(body + '\n');
    return;
  }

  const result = await postOrUpdate({
    token: env.GITHUB_TOKEN,
    repo: env.GITHUB_REPOSITORY,
    pr: env.PR_NUMBER,
    body,
    apiUrl: env.GITHUB_API_URL || 'https://api.github.com',
  });
  process.stderr.write('focus-audit: comment ' + result.action + ' (' + result.url + ')\n');
}

if (import.meta.url === 'file://' + process.argv[1]) {
  main().catch((error) => {
    process.stderr.write('focus-audit: could not comment on the pull request: ' + error.message + '\n');
    process.exitCode = 1;
  });
}
