import { highlightCode } from "@getsolo/highlight";

// Bound both the synchronous parser work and the number of native text spans.
// Minified HTML and files containing inline base64 often have very few lines.
export function highlightSmallSource(source: string, filename: string) {
  if (source.length > 24 * 1024) return null;
  const lines = source.split("\n");
  if (lines.length > 240 || lines.some((line) => line.length > 2048)) return null;
  try {
    const tokens = highlightCode(source, filename);
    return tokens.reduce((total, row) => total + row.length, 0) <= 800 ? tokens : null;
  } catch {
    return null;
  }
}

export interface SourceBlock {
  start: number;
  end: number;
  line: number;
}

// Index ranges only. Split and format text inside the list's render window.
// Remember the next newline so a single long line takes linear time.
export function indexSourceBlocks(source: string): SourceBlock[] {
  const result: SourceBlock[] = [];
  let newline = source.indexOf("\n");
  let line = 1;
  for (let start = 0; start < source.length; ) {
    const firstLine = line;
    const limit = Math.min(start + 2048, source.length);
    let end = start;
    while (newline >= 0 && newline < limit && line - firstLine < 16) {
      end = newline + 1;
      newline = source.indexOf("\n", end);
      line++;
    }
    if (end === start) {
      end = limit;
      const last = source.charCodeAt(end - 1);
      if (end < source.length && ((last >= 0xd800 && last <= 0xdbff) ||
        (last === 13 && source.charCodeAt(end) === 10))) end--;
    }
    result.push({ start, end, line: firstLine });
    start = end;
  }
  return result;
}
