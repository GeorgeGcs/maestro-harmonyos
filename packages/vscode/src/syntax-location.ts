import * as path from 'node:path';
import { matchesDocumentPath } from './file-path';

export interface SyntaxLocation { line: number; column: number; message: string }

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;

export async function syntaxLocation(output: string, file: string, cwd: string): Promise<SyntaxLocation | undefined> {
  const lines = output.replace(ANSI, '').split(/\r?\n/);
  const root = path.parse(cwd).root;
  for (let index = 0; index < lines.length; index++) {
    const text = lines[index].trim();
    const match = /^(.*?) at (.+):(\d+):(\d+)$/.exec(text) ??
      /^(Failed to parse file): (.+):(\d+)$/.exec(text);
    if (!match) continue;
    const [, message, source, lineText, columnText = '1'] = match;
    // The pinned Maestro parser reports command errors against a synthetic root path.
    if (!path.isAbsolute(source) || (path.relative(path.join(root, 'syntax-checker'), source) !== '' &&
      !await matchesDocumentPath(file, source))) continue;
    const line = Number(lineText), column = Number(columnText);
    if (Number.isSafeInteger(line) && line > 0 && Number.isSafeInteger(column) && column > 0) {
      return { line: line - 1, column: column - 1, message: withDetail(message, lines, index) };
    }
  }
  return undefined;
}

// The CLI prints the concrete parse reason on the lines after the location header.
function withDetail(message: string, lines: string[], headerIndex: number): string {
  const detail: string[] = [];
  for (let index = headerIndex + 1; index < lines.length && detail.length < 2; index++) {
    const text = lines[index].trim();
    if (text) detail.push(text);
  }
  return detail.length ? `${message}: ${detail.join(' ')}` : message;
}

// Fallback message when the CLI output carries no line/column location at all.
export function syntaxSummary(output: string): string {
  const lines = output.replace(ANSI, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const summary = lines.slice(0, 2).join(' ');
  if (!summary) return 'Maestro 语法检查未通过';
  return summary.length > 300 ? summary.slice(0, 297) + '...' : summary;
}
