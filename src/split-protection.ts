/** Explicit, literal ranges are streamable; arbitrary JavaScript regexes are not.
 * Recognize the common literal-start + lazy wildcard + literal-end exclusion form.
 * Other prompt regexes still run on each completed translatable segment.
 */
export interface ProtectedRange {
  start: string;
  end: string;
  ignoreCase: boolean;
}

export function promptProtectedRanges(scripts: any[], placement: number, disabled = false): ProtectedRange[] {
  if (disabled) return [];
  const ranges: ProtectedRange[] = [];
  for (const script of scripts) {
    if (script.disabled || !script.promptOnly || !script.placement?.includes(placement)) continue;
    if (Number(script.minDepth) > 0) continue;
    if (
      script.replaceString !== '' ||
      Number(script.substituteRegex ?? 0) !== 0 ||
      typeof script.findRegex !== 'string'
    )
      continue;
    let pattern = script.findRegex;
    let flags = '';
    const delimiter = pattern.lastIndexOf('/');
    if (pattern.startsWith('/') && delimiter > 0 && /^[dgimsuvy]*$/.test(pattern.slice(delimiter + 1))) {
      flags = pattern.slice(delimiter + 1);
      pattern = pattern.slice(1, delimiter);
    }
    try {
      new RegExp(pattern, flags);
    } catch {
      continue;
    }
    if (flags.includes('y')) continue;
    const wildcard = /(?:\[\\s\\S\]|\[\\S\\s\]|\.)(?:\*|\+)\?/g;
    const matches = [...pattern.matchAll(wildcard)];
    if (matches.length !== 1) continue;
    const match = matches[0];
    // Dot without dotAll does not protect a multiline block.
    if (match[0].startsWith('.') && !flags.includes('s')) continue;
    const start = literal(pattern.slice(0, match.index));
    const end = literal(pattern.slice(match.index! + match[0].length));
    if (start && end) ranges.push({ start, end, ignoreCase: flags.includes('i') });
  }
  return ranges;
}

function literal(pattern: string): string | undefined {
  let text = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      const next = pattern[++i];
      if (next === 'n') text += '\n';
      else if (next === 'r') text += '\r';
      else if (next === 't') text += '\t';
      else if (next && /[^A-Za-z0-9]/.test(next)) text += next;
      else return;
    } else if (/[.*+?()[\]{}^$|]/.test(ch)) return;
    else text += ch;
  }
  return text || undefined;
}

interface ProtectedSpan {
  start: number;
  /** Undefined means this structure is still arriving. */
  end?: number;
  partial?: boolean;
}

/** Find only the first structural span. Ordinary text before it can be dispatched
 * immediately; an unfinished tail never blocks that prefix. Tags are preserved
 * individually, so a surrounding <div> does not delay all of its narrative text.
 */
export function firstProtectedSpan(text: string, ranges: ProtectedRange[] = []): ProtectedSpan | undefined {
  let rangeSpan: ProtectedSpan | undefined;
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const range of ranges) {
    const flags = range.ignoreCase ? 'i' : '';
    const open = new RegExp(escape(range.start), flags).exec(text);
    if (open && (!rangeSpan || open.index < rangeSpan.start)) {
      const ending = new RegExp(escape(range.end), flags + 'g');
      ending.lastIndex = open.index + open[0].length;
      const close = ending.exec(text);
      rangeSpan = { start: open.index, end: close ? close.index + close[0].length : undefined };
    }
    for (let length = Math.min(range.start.length - 1, text.length); length > 0; length--) {
      const start = text.length - length;
      if (rangeSpan && rangeSpan.start <= start) break;
      if (new RegExp('^' + escape(range.start.slice(0, length)) + '$', flags).test(text.slice(start))) {
        rangeSpan = { start, partial: true };
        break;
      }
    }
  }
  for (let i = 0; i < text.length; i++) {
    if (rangeSpan?.start === i) return rangeSpan;
    const rest = text.slice(i);
    if ((i === 0 || text[i - 1] === '\n') && /^(?: {0,3})(?:`{3,}|~{3,})/.test(rest)) {
      const opening = /^(?: {0,3})(`{3,}|~{3,})[^\n]*\n/.exec(rest);
      if (!opening) return { start: i };
      const marker = opening[1];
      const escaped = marker[0] === '`' ? '`' : '~';
      const closing = new RegExp('^ {0,3}' + escaped + '{' + marker.length + ',}[ \\t]*(?:\\r?\\n|$)', 'm');
      const close = closing.exec(rest.slice(opening[0].length));
      // A closing line may acquire more characters until its newline arrives.
      const end = close ? i + opening[0].length + close.index + close[0].length : undefined;
      return { start: i, end: end === text.length && !text.endsWith('\n') ? undefined : end };
    }
    if (text[i] === '`') {
      const marker = /^`+/.exec(rest)![0];
      const close = text.indexOf(marker, i + marker.length);
      return { start: i, end: close < 0 ? undefined : close + marker.length };
    }
    if (rest.startsWith('<!--')) {
      const close = text.indexOf('-->', i + 4);
      return { start: i, end: close < 0 ? undefined : close + 3 };
    }
    if (text[i] === '<') {
      const tag = /^<\/?[A-Za-z][\w:.-]*(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>/.exec(rest);
      if (tag) return { start: i, end: i + tag[0].length };
      if (rest === '<' || rest === '</' || '<!--'.startsWith(rest) || /^<\/?[A-Za-z][^>]*$/.test(rest))
        return { start: i, partial: true };
    }
    if (rest.startsWith('{{')) {
      let depth = 1;
      let end = i + 2;
      for (; end < text.length; end++) {
        if (text.startsWith('{{', end)) {
          depth++;
          end++;
        } else if (text.startsWith('}}', end)) {
          depth--;
          end++;
          if (!depth) break;
        }
      }
      return { start: i, end: depth ? undefined : end + 1 };
    }
    if (rest === '{') return { start: i, partial: true };
  }
}

/** Exclude protected material from reference context as well as API source. */
export function referenceText(text: string, ranges: ProtectedRange[]): string {
  let result = '';
  while (text) {
    const span = firstProtectedSpan(text, ranges);
    if (!span) return result + text;
    result += text.slice(0, span.start);
    if (span.end === undefined) break;
    text = text.slice(span.end);
  }
  return result;
}
