import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

export interface Finding {
  level: 'error' | 'warning' | 'info';
  rule: string;
  message: string;
  selector?: string;
  selectors?: string[];
}

export interface AuditResult {
  url: string;
  version: string;
  summary: { stops: number; errors: number; warnings: number; info: number };
  totalFocusable: number;
  findings: Finding[];
  stops: Array<{ order: number; selector: string; name: string; tag: string; tabindex?: string | null; sentinel?: boolean; end?: boolean }>;
}

export interface RunOptions {
  command: string;
  commandArgs: string[];
  maxStops: number;
  failOn: 'error' | 'warning' | 'none';
  timeoutMs?: number;
}

export interface RunOutcome {
  result: AuditResult;
  reportPath: string;
  exitCode: number;
  stderr: string;
}

/** Runs the Focus Audit CLI against a target and returns the parsed report. */
export async function runAudit(target: string, options: RunOptions): Promise<RunOutcome> {
  const dir = await mkdtemp(path.join(tmpdir(), 'focus-audit-vscode-'));
  const jsonPath = path.join(dir, 'report.json');
  const htmlPath = path.join(dir, 'report.html');
  const args = [
    ...options.commandArgs,
    target,
    '--json', jsonPath,
    '--html', htmlPath,
    '--max-stops', String(options.maxStops),
    '--fail-on', options.failOn,
  ];

  const { code, stderr } = await new Promise<{ code: number; stderr: string }>((resolve) => {
    const child = spawn(options.command, args, { shell: process.platform === 'win32' });
    let err = '';
    child.stderr.on('data', (chunk) => { err += String(chunk); });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      err += '\nTimed out after ' + Math.round((options.timeoutMs ?? 180000) / 1000) + 's';
    }, options.timeoutMs ?? 180000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ code: status ?? 2, stderr: err }); });
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: 2, stderr: err + '\n' + error.message }); });
  });

  if (code === 2) {
    throw new Error('Focus Audit could not run: ' + (stderr.trim() || 'unknown error'));
  }

  const result = JSON.parse(await readFile(jsonPath, 'utf8')) as AuditResult;
  return { result, reportPath: htmlPath, exitCode: code, stderr };
}

/** The lines the extension shows in its virtual document, one finding per line. */
export function reportLines(result: AuditResult): string[] {
  const lines: string[] = [];
  lines.push('Focus audit: ' + result.url);
  lines.push(result.summary.stops + ' tab stops, ' + result.totalFocusable + ' focusable controls in the DOM, '
    + result.summary.errors + ' errors, ' + result.summary.warnings + ' warnings');
  lines.push('');
  if (!result.findings.length) {
    lines.push('No focus problems found on this load.');
    return lines;
  }
  for (const finding of result.findings) {
    const where = finding.selectors && finding.selectors.length
      ? ' [' + finding.selectors.slice(0, 4).join(' ') + (finding.selectors.length > 4 ? ' …' : '') + ']'
      : finding.selector ? ' [' + finding.selector + ']' : '';
    lines.push(finding.rule + where + ': ' + finding.message);
  }
  return lines;
}

/** Line numbers (0-based) of the finding lines, for the diagnostics. */
export function findingLineNumbers(result: AuditResult): number[] {
  const lines = reportLines(result);
  const first = lines.findIndex((line) => line.includes(': ') && !line.startsWith('Focus audit:') && !line.startsWith('No focus problems'));
  const numbers: number[] = [];
  let index = first;
  for (const _finding of result.findings) {
    numbers.push(index);
    index += 1;
  }
  return numbers;
}
