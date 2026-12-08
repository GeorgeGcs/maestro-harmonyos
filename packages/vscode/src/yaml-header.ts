// Detects the Maestro config header without a full YAML parse. A header counts when
// `appId` appears as a top-level block key or as any key of an inline flow mapping.
// Comment lines and indented block-scalar content must not qualify.
export function hasFlowHeader(source: string): boolean {
  const [first, second] = source.replace(/^\uFEFF/, '').split(/^---[ \t]*(?:#.*)?\r?$/m, 2);
  const preamble = first.split(/\r?\n/).every(line => !line.trim() || /^[#%]/.test(line.trimStart()));
  const header = preamble ? second ?? '' : first;
  for (const rawLine of header.split(/\r?\n/)) {
    const line = stripComment(rawLine);
    if (/^(?:appId|"appId"|'appId')[ \t]*:/.test(line)) return true;
    if (/[{,][ \t]*(?:appId|"appId"|'appId')[ \t]*:/.test(line)) return true;
  }
  return false;
}

function stripComment(line: string): string {
  if (line.trimStart().startsWith('#')) return '';
  const index = line.indexOf(' #');
  return index >= 0 ? line.slice(0, index) : line;
}
