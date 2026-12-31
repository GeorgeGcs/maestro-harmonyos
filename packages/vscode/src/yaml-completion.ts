import * as vscode from 'vscode';
import { completeFlow, suggestedKey } from './flow-completion';
import { referenceAt } from './flow-dependencies';
import { hasFlowHeader } from './yaml-header';
import { commandHelp, createFlowHelp } from './flow-help';

export { hasFlowHeader };

export function registerMaestroDefinitions(): vscode.Disposable {
  return vscode.languages.registerDefinitionProvider({ language: 'yaml', scheme: 'file' }, {
    async provideDefinition(document, position, token) {
      const folder = vscode.workspace.getWorkspaceFolder(document.uri);
      if (!folder || !vscode.workspace.isTrusted || token.isCancellationRequested) return;
      const text = document.getText(), version = document.version;
      if (text.length > 1024 * 1024 || !hasFlowHeader(text)) return;
      const ref = await referenceAt(text, document.offsetAt(position), document.uri.fsPath, folder.uri.fsPath);
      if (!ref || token.isCancellationRequested || document.version !== version || document.isClosed) return;
      return [{
        originSelectionRange: new vscode.Range(document.positionAt(ref.start), document.positionAt(ref.end)),
        targetUri: vscode.Uri.file(ref.file),
        targetRange: new vscode.Range(0, 0, 0, 0),
      }];
    },
  });
}

export function registerMaestroFixes(): vscode.Disposable {
  return vscode.languages.registerCodeActionsProvider({ language: 'yaml', scheme: 'file' }, {
    provideCodeActions(document, _range, context, token) {
      if (document.isDirty || document.isClosed) return;
      const actions: vscode.CodeAction[] = [];
      for (const diagnostic of context.diagnostics) {
        if (token.isCancellationRequested) break;
        if (diagnostic.source !== 'Maestro' || typeof diagnostic.code !== 'string') continue;
        const change = suggestedKey(document.getText(), document.offsetAt(diagnostic.range.start), diagnostic.code, diagnostic.message);
        if (!change) continue;
        const action = new vscode.CodeAction(`将 ${change.original} 改为 ${change.replacement}`, vscode.CodeActionKind.QuickFix);
        action.diagnostics = [diagnostic];
        action.edit = new vscode.WorkspaceEdit();
        action.edit.replace(document.uri, new vscode.Range(document.positionAt(change.from), document.positionAt(change.to)), change.replacement);
        actions.push(action);
      }
      return actions;
    },
  }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] });
}

const itemKinds = {
  command: vscode.CompletionItemKind.Keyword,
  property: vscode.CompletionItemKind.Property,
  value: vscode.CompletionItemKind.Value,
};

export function registerMaestroCompletion(): vscode.Disposable {
  const files = { language: 'yaml', scheme: 'file' };
  const completionProvider = vscode.languages.registerCompletionItemProvider(files, {
    provideCompletionItems(document, position) {
      const completion = completeFlow(document.getText(), document.offsetAt(position));
      if (!completion) return;
      const range = new vscode.Range(document.positionAt(completion.start), position);
      return completion.choices.map(choice => {
        const item = new vscode.CompletionItem(choice.name, itemKinds[completion.slot]);
        item.range = range;
        item.insertText = choice.text;
        const key = completion.slot === 'command' ? choice.name : choice.helpKey;
        const help = key ? commandHelp(key) : undefined;
        item.detail = help ? `Maestro · HarmonyOS ${help.kind}` : 'Maestro';
        if (help) item.documentation = help.detail;
        if (completion.slot === 'value') item.sortText = (help?.kind === '未支持' ? '1' : '0') + choice.name;
        return item;
      });
    },
  }, ' ', '-', ':');
  const helpByDocument = new WeakMap<vscode.TextDocument, { version: number; help: ReturnType<typeof createFlowHelp> }>();
  const hover = vscode.languages.registerHoverProvider(files, {
    provideHover(document, position, token) {
      const word = document.getWordRangeAtPosition(position, /[a-zA-Z]+/);
      if (!word || token.isCancellationRequested) return;
      let cached = helpByDocument.get(document);
      if (cached?.version !== document.version) {
        cached = { version: document.version, help: createFlowHelp(document.getText()) };
        helpByDocument.set(document, cached);
      }
      const help = cached.help.at(document.offsetAt(position));
      if (!help) return;
      const body = new vscode.MarkdownString(`**HarmonyOS · ${help.kind}**\n\n`).appendText(help.detail);
      return new vscode.Hover(body, new vscode.Range(document.positionAt(help.start), document.positionAt(help.end)));
    },
  });
  return vscode.Disposable.from(completionProvider, hover);
}
