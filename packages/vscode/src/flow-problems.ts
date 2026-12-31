import * as vscode from 'vscode';
import { FlowDiagnostic } from './flow-check';
import { diagnosticHint } from './flow-help';
import { documentFileKey, pathKey } from './file-path';

type Source = { uri: vscode.Uri; issues: FlowDiagnostic[] };
type Target = { uri: vscode.Uri; owners: Map<string, Source> };

// A referenced file may contribute the same error to several independent entry points.
export class FlowProblems implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('maestro-syntax');
  private readonly targets = new Map<string, Target>();

  clear(uri: vscode.Uri, edited = false): void {
    const key = pathKey(uri.fsPath);
    for (const [target, group] of this.targets) {
      if (edited && target === key) group.owners.clear();
      else if (!group.owners.delete(key)) continue;
      this.refresh(target, group);
    }
  }

  private refresh(key: string, target: Target): void {
    if (!target.owners.size) {
      this.targets.delete(key);
      this.collection.delete(target.uri);
      return;
    }
    const document = vscode.workspace.textDocuments.find(doc => doc.uri.scheme === 'file' && pathKey(doc.uri.fsPath) === key);
    // The CLI controls severity, location and the original message. An explanation
    // can only use the saved target already resolved for this set of diagnostics.
    const hintFor = diagnosticHint(() => document && !document.isDirty && !document.isClosed
      ? document.getText() : undefined);
    const merged = new Map<string, vscode.Diagnostic>();
    for (const [owner, { uri, issues }] of target.owners) {
      const seen = new Set<string>();
      for (const issue of issues) {
        const line = (issue.line ?? 1) - 1, column = (issue.column ?? 1) - 1;
        // The offline checker uses FLOW_SYNTAX even when the same message comes from check-syntax.
        const id = JSON.stringify([line, column, issue.severity, issue.message]);
        if (seen.has(id)) continue;
        seen.add(id);
        let diagnostic = merged.get(id);
        if (!diagnostic) {
          const range = new vscode.Range(line, column, line, column + 1);
          const severity = issue.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
          diagnostic = new vscode.Diagnostic(document?.validateRange(range) ?? range, issue.message, severity);
          diagnostic.source = 'Maestro';
          diagnostic.code = issue.code;
          const hint = hintFor(issue);
          if (hint) diagnostic.relatedInformation = [new vscode.DiagnosticRelatedInformation(
            new vscode.Location(target.uri, diagnostic.range), '鸿蒙参数说明 · ' + hint)];
          merged.set(id, diagnostic);
        } else if (diagnostic.code === 'FLOW_SYNTAX') {
          diagnostic.code = issue.code;
        }
        if (owner !== key && /\.ya?ml$/i.test(uri.fsPath)) {
          const location = new vscode.Location(uri, new vscode.Range(0, 0, 0, 0));
          (diagnostic.relatedInformation ??= []).push(new vscode.DiagnosticRelatedInformation(location, `检查入口 · ${uri.fsPath}`));
        }
      }
    }
    this.collection.set(target.uri, [...merged.values()]);
  }

  async publish(uri: vscode.Uri, issues: FlowDiagnostic[], signal: AbortSignal, current?: () => boolean) {
    return this.publishMany([{ uri, issues }], signal, current);
  }

  async publishMany(sources: Source[], signal: AbortSignal, current: () => boolean = () => true): Promise<boolean> {
    signal.throwIfAborted();
    const open = vscode.workspace.textDocuments.filter(doc => doc.uri.scheme === 'file');
    const documents = new Map(open.map(doc => [pathKey(doc.uri.fsPath), doc]));
    const aliases = new Map(await Promise.all(open.map(async doc => [await documentFileKey(doc.uri.fsPath), doc] as const)));
    const versions = new Map(open.map(doc => [doc, doc.version]));
    const resolved = new Map<string, vscode.TextDocument | undefined>();
    const staged = new Map<string, Target>();
    for (const { uri: owner, issues } of sources) {
      const entry = pathKey(owner.fsPath);
      for (const issue of issues) {
        signal.throwIfAborted();
        const name = pathKey(issue.file);
        if (!resolved.has(name)) resolved.set(name, documents.get(name) ?? aliases.get(await documentFileKey(issue.file)));
        const uri = resolved.get(name)?.uri ?? vscode.Uri.file(issue.file);
        const key = pathKey(uri.fsPath);
        let group = staged.get(key);
        if (!group) staged.set(key, group = { uri, owners: new Map() });
        let source = group.owners.get(entry);
        if (!source) group.owners.set(entry, source = { uri: owner, issues: [] });
        source.issues.push(issue);
      }
    }
    signal.throwIfAborted();
    if (!current() || [...resolved.values()].some(doc => doc && (doc.isDirty || doc.isClosed || doc.version !== versions.get(doc)))) return false;
    // Do not mutate the published diagnostics until every file in the batch has been resolved.
    const replaced = new Set(sources.map(source => pathKey(source.uri.fsPath)));
    for (const [key, previous] of this.targets) {
      let changed = false;
      for (const owner of replaced) if (previous.owners.delete(owner)) changed = true;
      if (changed && !staged.has(key)) this.refresh(key, previous);
    }
    for (const [key, next] of staged) {
      const previous = this.targets.get(key);
      if (previous) for (const [id, source] of previous.owners) next.owners.set(id, source);
      this.targets.set(key, next);
      this.refresh(key, next);
    }
    return true;
  }

  dispose(): void {
    this.targets.clear();
    this.collection.dispose();
  }
}
