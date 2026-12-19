import { firstProtectedSpan, referenceText } from './tag-protection.js';

export type SplitBoundary = 'sentence' | 'line' | 'paragraph';

export interface SplitOptions {
  streaming?: boolean;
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

/** Split the whole source at natural boundaries, skipping over intact tag blocks. */
export function findSplitBoundary(text: string, options: SplitOptions): number {
  let span = firstProtectedSpan(text);
  for (let i = options.chunkChars; i < text.length; i++) {
    while (span?.end !== undefined && span.end <= i) {
      const offset = span.end;
      const next = firstProtectedSpan(text.slice(offset));
      span = next && { start: offset + next.start, end: next.end === undefined ? undefined : offset + next.end };
    }
    if (span && i >= span.start) {
      if (span.end === undefined) return 0;
      i = span.end - 1;
      continue;
    }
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
  return 0;
}

interface Chunk {
  source: string;
  previousSource: string;
  translation?: string;
  partial?: string;
}

export interface SplitCallbacks {
  translate: (
    source: string,
    previousSource: string,
    signal: AbortSignal,
    preview?: (text: string) => void,
  ) => Promise<string | null>;
  progress: (text: string, completed: number, total: number, view: SplitPreview) => void;
  error?: (error: unknown) => void;
}

export interface SplitPreview {
  /** Whole display, in source order: completed translations replace only their own spans. */
  text: string;
  source: string;
  translatedParts: number;
  pendingParts: Array<{ index: number; end: number }>;
  /** Unknown until the source is sealed. */
  totalParts?: number;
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
  ) {
    this.completion = new Promise((resolve) => {
      this.resolve = resolve;
    });
    this.controller.signal.addEventListener('abort', () => this.settle(null), { once: true });
  }

  update(text: string, final = false): boolean {
    if (this.sealed || this.settled) return false;
    this.source = text;
    let remaining = text.slice(this.consumed);
    for (;;) {
      const end = findSplitBoundary(remaining, this.options) || (final ? remaining.length : 0);
      if (!end) break;
      const source = remaining.slice(0, end);
      this.chunks.push({
        source,
        previousSource: this.options.contextChars === 0 ? '' : this.referenceSource.slice(-this.options.contextChars),
      });
      // Send tagged source for translation, but remove whole blocks before budgeting references.
      if (this.options.contextChars > 0)
        this.referenceSource = (this.referenceSource + referenceText(source)).slice(-this.options.contextChars);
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
        ? await this.callbacks.translate(
            chunk.source,
            chunk.previousSource,
            this.controller.signal,
            this.options.streaming
              ? (text) => {
                  if (this.settled || chunk.translation !== undefined) return;
                  chunk.partial = (chunk.source.match(/^\s*/)?.[0] ?? '') + text.trimStart();
                  this.publish();
                }
              : undefined,
          )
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
    if (this.chunks.length === 0) return;
    let text = '';
    let completed = 0;
    for (const part of this.chunks) {
      if (part.translation === undefined) break;
      text += part.translation;
      completed += 1;
    }
    if (this.options.streaming) {
      // Buffer later chunks until their predecessors are complete.
      this.callbacks.progress(text, completed, this.chunks.length, {
        text: text + (this.chunks[completed]?.partial ?? ''),
        source: this.source,
        translatedParts,
        pendingParts: [],
        totalParts: this.sealed ? this.chunks.length : undefined,
      });
      return;
    }
    let display = '';
    const pendingParts: SplitPreview['pendingParts'] = [];
    this.chunks.forEach((part, index) => {
      display += part.translation ?? part.source;
      if (part.translation === undefined) pendingParts.push({ index: index + 1, end: display.length });
    });
    this.callbacks.progress(text, completed, this.chunks.length, {
      text: display + this.source.slice(this.consumed),
      source: this.source,
      translatedParts,
      pendingParts,
      totalParts: this.sealed ? this.chunks.length : undefined,
    });
  }
}
