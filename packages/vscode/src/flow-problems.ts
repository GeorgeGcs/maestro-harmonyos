import * as vscode from 'vscode';
import { FlowDiagnostic } from './flow-check';
import { documentFileKey, pathKey } from './file-path';

// One check can report several files. A recheck must also retire that check's child diagnostics.
export class FlowProblems implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('maestro-syntax');
  private readonly targets = new Map<string, { owner: string; uri: vscode.Uri }>();

  clear(uri: vscode.Uri): void {
    const key = pathKey(uri.fsPath);
    for (const [target, entry] of this.targets) {
      if (entry.owner !== key && target !== key) continue;
      this.collection.delete(entry.uri);
      this.targets.delete(target);
    }
  }

  async publish(owner: vscode.Uri, issues: FlowDiagnostic[], signal: AbortSignal): Promise<void> {
    if (!issues.length) return;
    const open = vscode.workspace.textDocuments.filter(doc => doc.uri.scheme === 'file');
    const documents = new Map(open.map(doc => [pathKey(doc.uri.fsPath), doc]));
    const aliases = new Map(await Promise.all(open.map(async doc => [await documentFileKey(doc.uri.fsPath), doc] as const)));
    const grouped = new Map<string, { uri: vscode.Uri; items: vscode.Diagnostic[] }>();
    const sources = new Map<string, vscode.TextDocument | undefined>();
    for (const issue of issues) {
      signal.throwIfAborted();
      const name = pathKey(issue.file);
      if (!sources.has(name)) sources.set(name, documents.get(name) ?? aliases.get(await documentFileKey(issue.file)));
      const document = sources.get(name);
      if (document?.isDirty || document?.isClosed) return;
      const uri = document?.uri ?? vscode.Uri.file(issue.file);
      const key = pathKey(uri.fsPath);
      let group = grouped.get(key);
      if (!group) grouped.set(key, group = { uri, items: [] });
      const line = (issue.line ?? 1) - 1, column = (issue.column ?? 1) - 1;
      const range = new vscode.Range(line, column, line, column + 1);
      const severity = issue.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
      const diagnostic = new vscode.Diagnostic(document?.validateRange(range) ?? range, issue.message, severity);
      diagnostic.source = 'Maestro';
      diagnostic.code = issue.code;
      group.items.push(diagnostic);
    }
    signal.throwIfAborted();
    for (const [key, { uri, items }] of grouped) {
      this.targets.set(key, { owner: pathKey(owner.fsPath), uri });
      this.collection.set(uri, items);
    }
  }

  dispose(): void {
    this.targets.clear();
    this.collection.dispose();
  }
}
