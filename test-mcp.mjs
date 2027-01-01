/**
 * Tests the Focus Audit MCP server with a real MCP client over stdio:
 * the official @modelcontextprotocol/sdk Client connected to mcp/server.mjs.
 *
 * Run with: node --test test-mcp.mjs
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(here, 'mcp', 'server.mjs');

let client;

function textOf(result) {
  return (result.content || []).filter((part) => part.type === 'text').map((part) => part.text).join('\n');
}

before(async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { ...process.env },
    stderr: 'pipe',
  });
  client = new Client({ name: 'focus-audit-test-client', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);
});

after(async () => {
  await client.close();
});

describe('MCP handshake and discovery', () => {
  test('server negotiates a protocol version and reports itself', () => {
    const info = client.getServerVersion();
    assert.equal(info.name, 'focus-audit');
    assert.match(info.version, /^\d+\.\d+\.\d+$/);
    assert.ok(client.getServerCapabilities().tools, 'server advertises tools');
  });

  test('tools/list exposes the audit tools with JSON schemas', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['audit_file', 'audit_html', 'audit_url', 'fix_guide']);
    const auditUrl = tools.find((t) => t.name === 'audit_url');
    assert.equal(auditUrl.inputSchema.type, 'object');
    assert.ok(auditUrl.inputSchema.properties.url, 'audit_url takes a url');
    assert.ok(auditUrl.description.length > 60, 'tool has a description an agent can act on');
  });
});

describe('auditing through the MCP server', () => {
  test('audit_file finds the two errors in the broken fixture', async () => {
    const result = await client.callTool({
      name: 'audit_file',
      arguments: { path: path.join(here, 'fixtures', 'bad.html') },
    });
    assert.notEqual(result.isError, true, textOf(result));
    const text = textOf(result);
    assert.match(text, /2 errors, 3 warnings/);
    assert.match(text, /focus-trap/);
    assert.match(text, /invisible-focus/);
    assert.match(text, /HTML report: /);

    const data = result.structuredContent;
    assert.equal(data.summary.errors, 2);
    assert.equal(data.summary.warnings, 3);
    assert.ok(data.tabOrder.length >= 8, 'tab order is returned');
    assert.ok(data.findings.some((f) => f.rule === 'focus-trap' && f.level === 'error'));
  });

  test('audit_file passes the clean fixture', async () => {
    const result = await client.callTool({
      name: 'audit_file',
      arguments: { path: path.join(here, 'fixtures', 'good.html') },
    });
    assert.notEqual(result.isError, true, textOf(result));
    assert.match(textOf(result), /No focus problems found/);
    assert.equal(result.structuredContent.summary.errors, 0);
  });

  test('audit_html audits markup an agent is still writing', async () => {
    const html = `<!doctype html><html lang="en"><head><title>Draft</title>
      <style>button:focus{outline:none}</style></head><body>
      <button id="a">A</button><button id="b">B</button>
      <script>
        const a = document.getElementById('a');
        const b = document.getElementById('b');
        a.addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); a.focus(); } });
        b.addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); a.focus(); } });
      </script></body></html>`;
    const result = await client.callTool({ name: 'audit_html', arguments: { html } });
    assert.notEqual(result.isError, true, textOf(result));
    const text = textOf(result);
    assert.match(text, /tab-stopped/, 'Tab never leaves the first button, so the run stops there');
    assert.match(text, /no-focus-indicator/);
    assert.ok(result.structuredContent.summary.warnings >= 1);
    assert.ok(result.structuredContent.findings.some((finding) => finding.rule === 'tab-stopped'));
  });

  test('a bad target comes back as a tool error, not a crash', async () => {
    const result = await client.callTool({
      name: 'audit_file',
      arguments: { path: path.join(here, 'fixtures', 'does-not-exist.html') },
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /could not run|no JSON report/i);
  });

  test('fix_guide returns the remediation for a rule from a finding', async () => {
    const result = await client.callTool({ name: 'fix_guide', arguments: { rule: 'focus-trap' } });
    const text = textOf(result);
    assert.match(text, /WCAG 2\.1\.2/);
    assert.match(text, /preventDefault/);
  });
});
