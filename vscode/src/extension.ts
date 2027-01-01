import * as vscode from 'vscode';
import { runAudit, reportLines, findingLineNumbers, AuditResult, Finding } from './audit';

const SCHEME = 'focus-audit';
const STATE_KEY = 'focusAudit.lastReport';

let diagnostics: vscode.DiagnosticCollection;
let lastReportPath: string | undefined;
let output: vscode.OutputChannel;
let content = new Map<string, string[]>();

class ReportProvider implements vscode.TextDocumentContentProvider {
  onDidChangeEmitter = new vscode.EventEmitter<vscode.Uri>();
  onDidChange = this.onDidChangeEmitter.event;

  provideTextDocumentContent(uri: vscode.Uri): string {
    return (content.get(uri.toString()) || []).join('\n');
  }

  update(uri: vscode.Uri, lines: string[]) {
    content.set(uri.toString(), lines);
    this.onDidChangeEmitter.fire(uri);
  }
}

const provider = new ReportProvider();

function severityOf(finding: Finding): vscode.DiagnosticSeverity {
  if (finding.level === 'error') return vscode.DiagnosticSeverity.Error;
  if (finding.level === 'warning') return vscode.DiagnosticSeverity.Warning;
  return vscode.DiagnosticSeverity.Information;
}

export function activate(context: vscode.ExtensionContext) {
  diagnostics = vscode.languages.createDiagnosticCollection('focus-audit');
  output = vscode.window.createOutputChannel('Focus Audit');
  context.subscriptions.push(diagnostics, output);
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME, provider));
  lastReportPath = context.workspaceState.get<string>(STATE_KEY);

  const settings = () => {
    const config = vscode.workspace.getConfiguration('focusAudit');
    return {
      command: config.get<string>('command', 'npx'),
      commandArgs: config.get<string[]>('commandArgs', ['-y', '--package', 'github:cxi09l/focus-audit', 'focus-audit']),
      maxStops: config.get<number>('maxStops', 60),
      failOn: config.get<'error' | 'warning' | 'none'>('failOn', 'none'),
    };
  };

  const show = async (target: string) => {
    const options = settings();
    output.show(true);
    output.appendLine('Auditing ' + target);

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Focus Audit: pressing Tab through ' + target, cancellable: false },
      async () => {
        let outcome;
        try {
          outcome = await runAudit(target, options);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          output.appendLine(message);
          void vscode.window.showErrorMessage('Focus Audit: ' + message);
          return;
        }

        const { result, reportPath } = outcome;
        lastReportPath = reportPath;
        await context.workspaceState.update(STATE_KEY, reportPath);

        const uri = vscode.Uri.parse(SCHEME + ':' + result.url);
        const lines = reportLines(result);
        provider.update(uri, lines);

        const numbers = findingLineNumbers(result);
        diagnostics.set(uri, result.findings.map((finding, index) => {
          const line = Math.max(0, Math.min(numbers[index] ?? 0, lines.length - 1));
          const range = new vscode.Range(line, 0, line, Math.max(1, lines[line]?.length ?? 1));
          const diagnostic = new vscode.Diagnostic(range, finding.rule + ': ' + finding.message, severityOf(finding));
          diagnostic.source = 'focus-audit';
          diagnostic.code = finding.rule;
          return diagnostic;
        }));

        output.appendLine(lines.join('\n'));

        if (!result.findings.length) {
          void vscode.window.showInformationMessage('Focus Audit: no focus problems found in ' + result.summary.stops + ' tab stops.');
          return;
        }

        const summary = result.summary.errors + ' errors, ' + result.summary.warnings + ' warnings';
        const choice = await vscode.window.showWarningMessage(
          'Focus Audit found ' + summary + ' in ' + result.summary.stops + ' tab stops.',
          'Show findings',
          'Open HTML report',
        );
        if (choice === 'Show findings') {
          const document = await vscode.workspace.openTextDocument(uri);
          await vscode.window.showTextDocument(document, { preview: false });
        } else if (choice === 'Open HTML report') {
          await vscode.env.openExternal(vscode.Uri.file(reportPath));
        }
      },
    );
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('focusAudit.auditUrl', async () => {
      const value = await vscode.window.showInputBox({
        prompt: 'URL to audit (a dev server like http://localhost:3000, or any page)',
        placeHolder: 'http://localhost:3000',
        value: 'http://localhost:3000',
      });
      if (value) await show(value);
    }),

    vscode.commands.registerCommand('focusAudit.auditFile', async (resource?: vscode.Uri) => {
      const uri = resource ?? vscode.window.activeTextEditor?.document.uri;
      if (!uri) {
        void vscode.window.showErrorMessage('Focus Audit: open an HTML file first, or run "Focus Audit: Audit a URL".');
        return;
      }
      await show(uri.fsPath);
    }),

    vscode.commands.registerCommand('focusAudit.openReport', async () => {
      if (!lastReportPath) {
        void vscode.window.showInformationMessage('Focus Audit: run an audit first.');
        return;
      }
      await vscode.env.openExternal(vscode.Uri.file(lastReportPath));
    }),

    vscode.commands.registerCommand('focusAudit.clear', () => {
      diagnostics.clear();
      content.clear();
      void vscode.window.showInformationMessage('Focus Audit: findings cleared.');
    }),
  );
}

export function deactivate() {
  diagnostics?.dispose();
  output?.dispose();
}
