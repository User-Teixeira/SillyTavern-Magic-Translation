/** Scan literal HTML/XML-style blocks for intact splitting and reference exclusion. */
const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const letter = (ch: string) => /[A-Za-z]/.test(ch);
const nameChar = (ch: string) => /[A-Za-z0-9_:.-]/.test(ch);

interface Tag {
  name: string;
  end?: number;
  closing?: boolean;
  single?: boolean;
}
function readTag(text: string, start: number): Tag | undefined {
  if (text.startsWith('<!--', start)) {
    const end = text.indexOf('-->', start + 4);
    return { name: '!', single: true, end: end < 0 ? undefined : end + 3 };
  }
  let i = start + 1;
  if (i === text.length || '<!--'.startsWith(text.slice(start))) return { name: '' };
  const closing = text[i] === '/';
  if (closing) i++;
  if (i === text.length) return { name: '' };
  if (!letter(text[i])) return;
  const nameStart = i++;
  while (i < text.length && nameChar(text[i])) i++;
  const name = text.slice(nameStart, i).toLowerCase();
  if (i < text.length && !/[\s/>]/.test(text[i])) return;
  let quote = '';
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return { name, closing, single: text[i - 1] === '/' || voidTags.has(name), end: i + 1 };
  }
  return { name, closing };
}

export function firstProtectedSpan(text: string): { start: number; end?: number } | undefined {
  for (let start = text.indexOf('<'); start >= 0; start = text.indexOf('<', start + 1)) {
    const opening = readTag(text, start);
    if (!opening) continue;
    if (opening.end === undefined || opening.closing || opening.single) return { start, end: opening.end };
    const stack = [opening.name];
    for (let next = text.indexOf('<', opening.end); next >= 0; ) {
      const tag = readTag(text, next);
      if (tag?.end === undefined) {
        if (tag) break;
        next = text.indexOf('<', next + 1);
        continue;
      }
      if (tag.closing) {
        if (tag.name === stack.at(-1)) stack.pop();
        if (!stack.length) return { start, end: tag.end };
      } else if (!tag.single) stack.push(tag.name);
      next = text.indexOf('<', tag.end);
    }
    return { start };
  }
}

export function referenceText(text: string): string {
  let result = '';
  while (text) {
    const span = firstProtectedSpan(text);
    if (!span) return result + text;
    result += text.slice(0, span.start);
    if (span.end === undefined) break;
    text = text.slice(span.end);
  }
  return result;
}
