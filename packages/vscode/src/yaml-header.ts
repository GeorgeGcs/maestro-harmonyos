import { isMap, parseDocument } from 'yaml';

export function hasFlowHeader(source: string): boolean {
  const { contents } = parseDocument(source, { prettyErrors: false });
  return isMap(contents) && contents.has('appId');
}
