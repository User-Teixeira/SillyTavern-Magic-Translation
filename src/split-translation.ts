import { firstProtectedSpan, ProtectedRange } from './split-protection.js';

export type SplitBoundary = 'sentence' | 'line' | 'paragraph';

export interface SplitOptions {
  chunkChars: number;
  concurrency: number;
  contextChars: number;
  boundary: SplitBoundary;
}

export const DEFAULT_SPLIT_OPTIONS: SplitOptions = {
  chunkChars: 2000,
  concurrency: 2,
  contextChars: 1000,
  boundary: 'line',
};

export function normalizeSplitOptions(options: Partial<SplitOptions>): SplitOptions {
  const integer = (value: number | undefined, fallback: number, min: number, max: number) =>
    Number.isFinite(value) ? Math.min(max, Math.max(min, Math.trunc(value!))) : fallback;
  return {
    chunkChars: integer(options.chunkChars, 2000, 100, 20000),
    concurrency: integer(options.concurrency, 2, 1, 8),
    contextChars: integer(options.contextChars, 1000, 0, 10000),
    boundary: ['sentence', 'line', 'paragraph'].includes(options.boundary ?? '') ? options.boundary! : 'line',
  };
}

/** Find completed text boundaries outside fenced code, inline code and HTML/XML elements.
 * Oversized structures stay intact: chunkChars is a target, not a hard truncation limit.
 */
export function findSplitBoundary(text: string, options: SplitOptions): number {
  let fence = '';
  let inline = '';
  const tags: string[] = [];
  const voidTags = new Set([
    'area',
    'base',
    'br',
    'col',
    'embed',
    'hr',
    'img',
    'input',
    'link',
    'meta',
    'param',
    'source',
    'track',
    'wbr',
  ]);
  for (let i = 0; i < text.length; ) {
    const rest = text.slice(i);
    const atLineStart = i === 0 || text[i - 1] === '\n';
    if (atLineStart && !inline) {
      const match = /^(?: {0,3})(`{3,}|~{3,})/.exec(rest);
      if (match) {
        const marker = match[1];
        if (!fence) fence = marker;
        else if (marker[0] === fence[0] && marker.length >= fence.length) fence = '';
        const lineEnd = text.indexOf('\n', i);
        // A partial opening/closing line is never a stable split point.
        if (lineEnd < 0) return 0;
        i = lineEnd;
      }
    }
    if (!fence && text[i] === '`') {
      const marker = /^`+/.exec(text.slice(i))![0];
      if (!inline) inline = marker;
      else if (inline === marker) inline = '';
      i += marker.length;
      continue;
    }
    if (!fence && !inline && text[i] === '<') {
      if (text.startsWith('<!--', i)) {
        const end = text.indexOf('-->', i + 4);
        if (end < 0) return 0;
        i = end + 3;
        continue;
      }
      // Consume attributes, including quoted '>' characters, as a single token.
      const tag = /^<\/?([A-Za-z][\w:.-]*)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>/.exec(rest);
      if (tag) {
        const name = tag[1].toLowerCase();
        if (tag[0].startsWith('</')) {
          if (tags.at(-1) === name) tags.pop();
        } else if (!tag[0].endsWith('/>') && !voidTags.has(name)) tags.push(name);
        i += tag[0].length;
        continue;
      }
      if (/^<\/?[A-Za-z]/.test(rest) && !rest.includes('>')) return 0;
    }
    if (!fence && !inline && tags.length === 0 && i >= options.chunkChars) {
      const boundary =
        options.boundary === 'paragraph'
          ? /^\r?\n[ \t]*\r?\n[\s]*/.exec(text.slice(i))
          : options.boundary === 'line'
            ? /^\r?\n[\s]*/.exec(text.slice(i))
            : /[.!?。！？]/.test(text[i - 1] ?? '')
              ? /^\s+/.exec(text.slice(i))
              : null;
      if (boundary) return i + boundary[0].length;
    }
    i += 1;
  }
  return 0;
}

interface Chunk {
  source: string;
  previousSource: string;
  translation?: string;
  preserved?: boolean;
}

export interface SplitCallbacks {
  translate: (source: string, previousSource: string, signal: AbortSignal) => Promise<string | null>;
  progress: (text: string, completed: number, total: number, view: SplitPreview) => void;
  error?: (error: unknown) => void;
}

export interface SplitPreview {
  /** Whole display, in source order: completed translations replace only their own spans. */
  text: string;
  source: string;
  translatedParts: number;
}

/** One independent, cancellable translation queue per message. Feed cumulative snapshots,
 * never individual tokens. Translation promises are deliberately not awaited by update().
 */
export class SplitTranslation {
  readonly controller = new AbortController();
  readonly completion: Promise<string | null>;
  private resolve!: (text: string | null) => void;
  private source = '';
  private consumed = 0;
  private chunks: Chunk[] = [];
  private next = 0;
  private active = 0;
  private sealed = false;
  private settled = false;
  private referenceSource = '';

  constructor(
    private options: SplitOptions,
    private callbacks: SplitCallbacks,
    private protectedRanges: ProtectedRange[] = [],
  ) {
    this.completion = new Promise((resolve) => {
      this.resolve = resolve;
    });
    this.controller.signal.addEventListener('abort', () => this.settle(null), { once: true });
  }

  accepts(text: string): boolean {
    // Only submitted text is immutable. Providers and ST may still clean up the
    // unsent tail (e.g. remove a final stop marker or trim trailing whitespace).
    const prefix = this.source.slice(0, this.consumed);
    return text.startsWith(prefix) || (prefix.startsWith(text) && /^\s*$/.test(prefix.slice(text.length)));
  }

  update(text: string, final = false): boolean {
    if (this.sealed || this.settled) return false;
    if (!this.accepts(text)) return false;
    // ST can trim the final newline after its text has already been translated.
    // Reconcile only an all-whitespace suffix, never edits to submitted content.
    if (text.length < this.consumed) {
      let remove = this.consumed - text.length;
      for (let i = this.chunks.length - 1; remove > 0 && i >= 0; i--) {
        const chunk = this.chunks[i];
        const length = Math.min(remove, chunk.source.length);
        chunk.source = chunk.source.slice(0, chunk.source.length - length);
        remove -= length;
        if (chunk.translation !== undefined)
          chunk.translation =
            chunk.preserved || !chunk.source.trim()
              ? chunk.source
              : chunk.translation.trimEnd() + (chunk.source.match(/\s*$/)?.[0] ?? '');
      }
      this.consumed = text.length;
    }
    this.source = text;
    let remaining = text.slice(this.consumed);
    for (;;) {
      const span = firstProtectedSpan(remaining, this.protectedRanges);
      const plainEnd = span?.start ?? remaining.length;
      const plain = remaining.slice(0, plainEnd);
      const preserved = span?.start === 0;
      const dispatchPrefix = span && !span.partial;
      const end = preserved
        ? (span.end ?? (final ? remaining.length : 0))
        : findSplitBoundary(plain, this.options) || (dispatchPrefix || final ? plainEnd : 0);
      if (!end) break;
      const source = remaining.slice(0, end);
      this.chunks.push({
        source,
        preserved,
        // Preserved structures are never sent as source or as previous-source context.
        ...(preserved ? { translation: source } : {}),
        previousSource: this.options.contextChars === 0 ? '' : this.referenceSource.slice(-this.options.contextChars),
      });
      if (!preserved && this.options.contextChars > 0)
        this.referenceSource = (this.referenceSource + source).slice(-this.options.contextChars);
      this.consumed += end;
      remaining = text.slice(this.consumed);
    }
    this.sealed = final;
    this.pump();
    this.publish();
    return true;
  }

  abort(): void {
    this.controller.abort();
  }

  private settle(result: string | null): void {
    if (this.settled) return;
    this.settled = true;
    this.resolve(result);
  }

  private pump(): void {
    if (this.settled) return;
    while (this.active < this.options.concurrency && this.next < this.chunks.length) {
      const chunk = this.chunks[this.next++];
      if (chunk.preserved) continue;
      this.active += 1;
      void this.run(chunk);
    }
    if (this.sealed && this.active === 0 && this.next === this.chunks.length) {
      this.settle(this.chunks.map((chunk) => chunk.translation ?? '').join(''));
    }
  }

  private async run(chunk: Chunk): Promise<void> {
    try {
      const translated = chunk.source.trim()
        ? await this.callbacks.translate(chunk.source, chunk.previousSource, this.controller.signal)
        : chunk.source;
      if (this.settled) return;
      if (translated === null || (chunk.source.trim() && !translated.trim()))
        throw new Error('A translation chunk returned no text.');
      // Code-block extraction may trim its contents; restore source separators explicitly.
      chunk.translation = chunk.source.trim()
        ? (chunk.source.match(/^\s*/)?.[0] ?? '') + translated.trim() + (chunk.source.match(/\s*$/)?.[0] ?? '')
        : chunk.source;
      this.publish();
    } catch (error) {
      if (!this.settled) {
        this.abort();
        this.callbacks.error?.(error);
      }
    } finally {
      this.active -= 1;
      this.pump();
    }
  }

  private publish(): void {
    if (this.settled) return;
    const translatedParts = this.chunks.filter((part) => part.translation !== undefined).length;
    if (translatedParts === 0) return;
    let text = '';
    let completed = 0;
    for (const part of this.chunks) {
      if (part.translation === undefined) break;
      text += part.translation;
      completed += 1;
    }
    this.callbacks.progress(text, completed, this.chunks.length, {
      text: this.chunks.map((part) => part.translation ?? part.source).join('') + this.source.slice(this.consumed),
      source: this.source,
      translatedParts,
    });
  }
}
