import { isMap, isScalar, isSeq, parseDocument, stringify, type YAMLMap } from 'yaml';
import schema from './flow-command-schema.json';
import platform from './harmonyos-command-support.json';
import { hasFlowHeader } from './yaml-header';
import { choiceKey, optionKey } from './flow-help';

type Argument = {
  name: string;
  kind: string;
  values?: readonly string[];
  aliases?: readonly string[];
};
type Command = {
  name: string;
  selector: boolean;
  bareString: boolean;
  shorthand?: { values?: readonly string[] };
  arguments: Argument[];
  variants: { arguments: Argument[] }[];
  requiredOneOf?: { names: string[]; exclusive: boolean };
};
type Slot = 'command' | 'property' | 'value';
type Choice = { name: string; text: string; helpKey?: string };
type Match = { slot: Slot; choices: Choice[] };
export type FlowCompletion = Match & { start: number };

const marker = '__maestro_completion__';
const permissionName = new RegExp('^(?:' + platform.permission.namePattern + ')$');
const commands = new Map<string, Command>(schema.commands.map(command => [command.name, command]));
const commandChoices = schema.commands.map(command => ({
  name: command.name,
  text: command.name + (command.bareString ? '' : command.shorthand ? ': ' : ':'),
}));

export function completeFlow(source: string, offset: number): FlowCompletion | undefined {
  const lineStart = source.lastIndexOf('\n', offset - 1) + 1;
  const nextLine = source.indexOf('\n', offset);
  const suffix = source.slice(offset, nextLine < 0 ? undefined : nextLine);
  if (suffix.trim() && !/^[ \t]+#/.test(suffix)) return;
  const prefix = source.slice(lineStart, offset);
  const listItem = /^ *- +([A-Za-z0-9]*)$/.exec(prefix);
  const property = /^ {2,}([A-Za-z0-9]*)$/.exec(prefix);
  const value = /^ *(?:- +)?[\w.-]+:(?: +([\w -]*))?$/.exec(prefix);
  const word = listItem?.[1] ?? property?.[1] ?? (value ? value[1] ?? '' : undefined);
  if (word === undefined) return;

  const beforeLine = source.slice(0, lineStart);
  const separator = [...beforeLine.matchAll(/^---[ \t]*(?:#.*)?\r?$/gm)]
    .find(candidate => hasFlowHeader(beforeLine.slice(0, candidate.index)));
  if (!separator) return;
  const bodyStart = separator.index! + separator[0].length;
  const start = offset - word.length;
  // Insert a parseable token at the cursor, so the same YAML parser resolves indentation,
  // sibling keys, comments, and command lists even before the user has finished the line.
  const valueSpace = value && prefix.endsWith(':') ? ' ' : '';
  const body = source.slice(bodyStart, start) + valueSpace + marker + (value ? '' : ':') + source.slice(offset);
  const document = parseDocument(body, { uniqueKeys: false });
  const found = inCommands(document.contents, start - bodyStart + valueSpace.length);
  if (!found || (found.slot === 'command' && !listItem) || (found.slot === 'value') !== Boolean(value)) return;
  const choices = found.choices.filter(choice => choice.name.toLowerCase().startsWith(word.toLowerCase()));
  return { slot: found.slot, start, choices: valueSpace ? choices.map(choice => ({ ...choice, text: valueSpace + choice.text })) : choices };
}

function scalar(node: unknown): string | undefined {
  return isScalar(node) && typeof node.value === 'string' ? node.value : undefined;
}

// One insertion, deletion, substitution or adjacent transposition. Ambiguous matches are never preferred.
function nearKey(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

export function suggestedKey(source: string, offset: number, code: string, message: string) {
  if (source.length > 1024 * 1024 || offset < 0 || offset >= source.length) return;
  const start = source.lastIndexOf('\n', offset - 1) + 1;
  const end = source.indexOf('\n', offset);
  const line = source.slice(start, end < 0 ? undefined : end);
  const match = /^( *(?:- +)?)([A-Za-z][A-Za-z0-9]{1,63}) *(?=:)/.exec(line);
  if (!match) return;
  const key = match[2], from = start + match[1].length, to = from + key.length;
  if (offset < from || offset > to) return;
  const command = match[1].includes('-');
  if (code !== 'FLOW_SYNTAX' && code !== (command ? 'invalid-command' : 'unknown-property')) return;
  // Bind to the exact key reported by Maestro, including when its column points to the colon.
  const prefix = (command ? 'Invalid Command: ' : 'Unknown Property: ') + key;
  if (message !== prefix && !message.startsWith(prefix + ':') && !message.startsWith(prefix + '.')) return;
  const separator = [...source.slice(0, start).matchAll(/^---[ \t]*(?:#.*)?\r?$/gm)]
    .find(candidate => hasFlowHeader(source.slice(0, candidate.index)));
  if (!separator) return;
  const base = separator.index! + separator[0].length;
  const doc = parseDocument(source.slice(base, from) + marker + source.slice(to), { prettyErrors: false });
  if (doc.errors.length) return;
  const found = inCommands(doc.contents, from - base);
  if (!found || found.slot !== (command ? 'command' : 'property')) return;
  const candidates = found.choices.filter(choice => nearKey(key, choice.name));
  if (candidates.length !== 1 || found.choices.some(choice => choice.name === key)) return;
  return { from, to, original: key, replacement: candidates[0].name };
}

function atCursor(node: unknown, offset: number): boolean {
  return isScalar(node) && node.value === marker && node.range?.[0] === offset;
}

function inCommands(node: unknown, offset: number): Match | undefined {
  if (!isSeq(node)) return;
  for (const step of node.items) {
    if (!isMap(step)) continue;
    for (const pair of step.items) {
      if (atCursor(pair.key, offset)) return { slot: 'command', choices: commandChoices };
      const command = commands.get(scalar(pair.key) ?? '');
      if (!command) continue;
      if (atCursor(pair.value, offset)) return valueChoices(command.name, undefined, command.shorthand?.values);
      if (!isMap(pair.value)) continue;
      const fields = commandFields(command, pair.value);
      const rule = command.requiredOneOf;
      const chosen = rule?.exclusive && pair.value.items.some(argument => rule.names.includes(scalar(argument.key) ?? ''));
      const found = inArguments(pair.value, fields, offset, chosen ? rule.names : [], command.name);
      if (found) return found;
    }
  }
}

function commandFields(command: Command, node: YAMLMap): Argument[] {
  const variantFields = command.variants.flatMap(variant => variant.arguments);
  const filledVariantFields = variantFields.filter(field => node.has(field.name) || field.aliases?.some(alias => node.has(alias)));
  const availableVariants = command.variants.filter(variant => filledVariantFields.every(field =>
    variant.arguments.some(argument => argument.name === field.name)));
  const fields = command.selector ? schema.selectorArguments : [...command.arguments, ...availableVariants.flatMap(variant => variant.arguments)];
  return [...new Map([...fields, ...schema.commonArguments].map(field => [field.name, field])).values()];
}

function inArguments(node: YAMLMap, fields: Argument[], offset: number, excluded: string[] = [], owner?: string): Match | undefined {
  for (const pair of node.items) {
    if (atCursor(pair.key, offset)) {
      return { slot: 'property', choices: fields
        .filter(field => !excluded.includes(field.name) && ![field.name, ...field.aliases ?? []].some(name => node.has(name)))
        .map(field => ({ name: field.name, text: field.name + ': ',
          helpKey: optionKey(owner, field.name) })) };
    }
    const key = scalar(pair.key) ?? '';
    const field = fields.find(candidate => candidate.name === key || candidate.aliases?.includes(key));
    if (!field) continue;
    if (atCursor(pair.value, offset)) return valueChoices(owner, field.name, field.values, field.kind === 'BOOLEAN');
    // Only suggest a decision for a single explicit HarmonyOS permission. Do not
    // turn arbitrary env/arguments maps or another platform's keys into permissions.
    if ((owner === 'launchApp' || owner === 'setPermissions') && field.name === 'permissions' &&
        isMap(pair.value) && pair.value.items.length === 1) {
      const entry = pair.value.items[0];
      if (permissionName.test(scalar(entry.key) ?? '') && atCursor(entry.value, offset)) {
        return { slot: 'value', choices: platform.permission.values.map(name => ({ name, text: name, helpKey: 'setPermissions' })) };
      }
    }
    if (field.kind === 'SELECTOR' && isMap(pair.value)) {
      const found = inArguments(pair.value, schema.selectorArguments, offset);
      if (found) return found;
    }
    if (field.kind === 'ARRAY' && field.name === 'commands') {
      const found = inCommands(pair.value, offset);
      if (found) return found;
    }
    if (field.kind === 'ARRAY' && field.name === 'containsDescendants' && isSeq(pair.value)) {
      for (const selector of pair.value.items) {
        if (!isMap(selector)) continue;
        const found = inArguments(selector, schema.selectorArguments, offset);
        if (found) return found;
      }
    }
  }
}

function valueChoices(owner: string | undefined, property: string | undefined, values: readonly string[] = [], boolean = false): Match {
  const options = boolean ? ['true', 'false'] : values;
  return { slot: 'value', choices: options.map(name => ({
    name, text: boolean ? name : stringify(name).trimEnd(), helpKey: choiceKey(owner, property, name),
  })) };
}
