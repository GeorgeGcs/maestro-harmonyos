import * as vscode from 'vscode';
import { completeFlow } from './flow-completion';

export { hasFlowHeader } from './yaml-header';

const itemKinds = {
  command: vscode.CompletionItemKind.Keyword,
  property: vscode.CompletionItemKind.Property,
  value: vscode.CompletionItemKind.Value,
};

export function registerMaestroCompletion(): vscode.Disposable {
  return vscode.languages.registerCompletionItemProvider({ language: 'yaml', scheme: 'file' }, {
    provideCompletionItems(document, position) {
      const completion = completeFlow(document.getText(), document.offsetAt(position));
      if (!completion) return;
      const range = new vscode.Range(document.positionAt(completion.start), position);
      return completion.choices.map(choice => {
        const item = new vscode.CompletionItem(choice.name, itemKinds[completion.slot]);
        item.range = range;
        item.insertText = choice.text;
        item.detail = 'Maestro';
        return item;
      });
    },
  }, ' ', '-', ':');
}
