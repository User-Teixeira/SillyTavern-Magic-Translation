import { normalizeSplitOptions } from './split-translation.js';

export interface SplitSettings {
  streamTranslation?: boolean;
  splitChunkChars: number;
  splitConcurrency: number;
  splitContextChars: number;
  splitUseContext: boolean;
  splitBoundary: 'sentence' | 'line' | 'paragraph';
}
export interface TranslationSettings extends SplitSettings {
  version: string;
  profile: string;
  prompt: string;
  filterCodeBlock: boolean;
  autoMode: 'none' | 'responses' | 'inputs' | 'both';
}
export const VERSION = '0.2.5';
export const DEFAULT_SPLIT_SETTINGS: SplitSettings = {
  splitChunkChars: 2000,
  splitConcurrency: 2,
  splitContextChars: 1000,
  splitUseContext: true,
  splitBoundary: 'line',
};
export const DEFAULT_PROMPT = `Translate CURRENT TEXT into Korean, preserving markdown.
Keep HTML/XML tag names and attributes unchanged; translate the text inside them.
Use PREVIOUS SOURCE only as context; do not translate, answer, or continue it.
Return only the translation, enclosed in one markdown code block.

PREVIOUS SOURCE:
{{previous_source}}

CURRENT TEXT:
{{prompt}}`;

/** Migrate the selected old preset once, then store just one ordinary prompt. */
export function readSettings(old: any = {}): TranslationSettings {
  const preset = old.promptPresets?.[old.promptPreset ?? 'default'];
  let prompt = old.prompt ?? preset?.content ?? old.template ?? DEFAULT_PROMPT;
  if (typeof prompt !== 'string') prompt = DEFAULT_PROMPT;
  if (typeof old.prompt !== 'string') {
    let language = old.targetLanguage || 'ko';
    try {
      language = new Intl.DisplayNames(['en'], { type: 'language' }).of(language) || language;
    } catch {}
    prompt = prompt
      .replace(/{{\s*language\s*}}/g, () => language)
      .replace(/{{\s*(?:message\.mes|chat_1)\s*}}/g, '{{prompt}}');
    // This was the stock preset's generated history loop, now supplied by previous_source.
    prompt = prompt.replace(/{{#each \(slice chat -3\)}}[\s\S]*?{{\/each}}/g, '');
  }
  const options = normalizeSplitOptions({
    chunkChars: old.splitChunkChars,
    concurrency: old.splitConcurrency,
    contextChars: old.splitContextChars,
    boundary: old.splitBoundary,
  });
  return {
    version: VERSION,
    streamTranslation: old.streamTranslation === true,
    profile: typeof old.profile === 'string' ? old.profile : '',
    prompt,
    filterCodeBlock: old.filterCodeBlock ?? preset?.filterCodeBlock ?? true,
    autoMode: ['none', 'responses', 'inputs', 'both'].includes(old.autoMode) ? old.autoMode : 'none',
    splitChunkChars: options.chunkChars,
    splitConcurrency: options.concurrency,
    splitContextChars: options.contextChars,
    splitUseContext: old.splitUseContext !== false,
    splitBoundary: options.boundary,
  };
}
