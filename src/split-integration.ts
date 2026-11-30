import { context } from './config.js';
import { SplitRuntime } from './split-runtime.js';
import { normalizeSplitOptions, SplitBoundary } from './split-translation.js';
import { ExtensionResources } from './resources.js';
import { chatIdentity } from './message-state.js';
// Resolved relative to dist/index.js by SillyTavern at runtime.
// @ts-ignore
import * as regexEngine from '../../../regex/engine.js';

export interface SplitSettings {
  splitTranslation: boolean;
  splitChunkChars: number;
  splitConcurrency: number;
  splitContextChars: number;
  splitBoundary: SplitBoundary;
}

export const DEFAULT_SPLIT_SETTINGS: SplitSettings = {
  splitTranslation: false,
  splitChunkChars: 2000,
  splitConcurrency: 2,
  splitContextChars: 1000,
  splitBoundary: 'line',
};

interface Integration {
  resources: ExtensionResources;
  settings: () => SplitSettings;
  automatic: () => boolean;
  filter: (message: any) => string;
  translator: (id: number) => (source: string, previous: string, signal: AbortSignal) => Promise<string | null>;
  controllers: Map<number, AbortController>;
  button: (id: number, translating: boolean) => void;
  save: (id: number, text: string) => Promise<void>;
  done: (id: number, automatic: boolean) => void;
  error: (error: unknown) => void;
}

function preview(id: number, text: string, status: string): void {
  const message = document.querySelector(`#chat .mes[mesid="${id}"]`);
  if (!message) return;
  let panel = message.querySelector('.magic_translation_preview');
  if (!panel) {
    panel = document.createElement('section');
    panel.className = 'magic_translation_preview';
    const label = document.createElement('div');
    label.className = 'magic_translation_preview_status';
    const content = document.createElement('div');
    content.className = 'magic_translation_preview_text';
    panel.append(label, content);
    message.querySelector('.mes_text')?.insertAdjacentElement('afterend', panel);
  }
  panel.querySelector('.magic_translation_preview_status')!.textContent = status;
  // Treat API output as text, not HTML. Full ST markdown rendering happens on final save.
  panel.querySelector('.magic_translation_preview_text')!.textContent = text;
}

/** Arbitrary prompt regexes can match backwards when a later closing tag arrives.
 * Do not send incomplete text to an API if any applicable prompt regex is active.
 * The completed, filtered message can still be translated in parallel chunks.
 */
export function shouldDeferForRegex(scripts: any[], placement: number, regexDisabled: boolean): boolean {
  return (
    !regexDisabled &&
    scripts.some(
      (script) =>
        !script.disabled &&
        script.promptOnly &&
        script.placement?.includes(placement) &&
        !(typeof script.minDepth === 'number' && script.minDepth > 0),
    )
  );
}

export function installSplitTranslation(integration: Integration): SplitRuntime {
  const current = () => SillyTavern.getContext() as any;
  const runtime = new SplitRuntime({
    enabled: () => integration.settings().splitTranslation === true,
    automatic: integration.automatic,
    options: () => {
      const settings = integration.settings();
      return normalizeSplitOptions({
        chunkChars: settings.splitChunkChars,
        concurrency: settings.splitConcurrency,
        contextChars: settings.splitContextChars,
        boundary: settings.splitBoundary,
      });
    },
    chatId: () => chatIdentity(current()),
    message: (id) => current().chat[id],
    source: integration.filter,
    deferStreaming: () => {
      if (typeof regexEngine.getRegexScripts !== 'function') return true;
      return shouldDeferForRegex(
        regexEngine.getRegexScripts({ allowedOnly: true }),
        regexEngine.regex_placement.AI_OUTPUT,
        current().extensionSettings.disabledExtensions?.includes('regex') ?? false,
      );
    },
    translator: integration.translator,
    started: (id, controller) => {
      integration.controllers.set(id, controller);
      integration.button(id, true);
    },
    ended: (id, controller) => {
      if (integration.controllers.get(id) !== controller) return;
      integration.controllers.delete(id);
      integration.button(id, false);
    },
    preview,
    clearPreview: (id) => document.querySelector(`#chat .mes[mesid="${id}"] .magic_translation_preview`)?.remove(),
    save: integration.save,
    done: integration.done,
    error: integration.error,
  });
  const events = current().eventTypes ?? current().event_types ?? {};
  let boundProcessor: any;
  let detachAbort = () => {};
  const releaseProcessor = () => {
    detachAbort();
    detachAbort = () => {};
    boundProcessor = undefined;
  };
  integration.resources.add(releaseProcessor);
  const on = (key: string, callback: (...args: any[]) => void) => {
    if (events[key]) integration.resources.listen(context.eventSource, events[key], callback);
  };
  integration.resources.add(() => {
    runtime.cancelAll();
    document.querySelectorAll?.('#chat .magic_translation_preview').forEach((element) => element.remove());
  });
  on('GENERATION_STARTED', (type: string, _options: unknown, dryRun: boolean) => {
    if (!dryRun && ['normal', 'regenerate', 'swipe', 'continue'].includes(type)) releaseProcessor();
    runtime.generationStarted(type, dryRun);
  });
  on('STREAM_TOKEN_RECEIVED', (text: string) => {
    if (!integration.settings().splitTranslation || !integration.automatic()) return;
    // Read a fresh context: the exported context snapshot predates StreamingProcessor creation.
    const processor = current().streamingProcessor;
    if (
      processor &&
      Number.isInteger(processor.messageId) &&
      processor.messageId >= 0 &&
      (typeof processor.result !== 'string' || processor.result === text)
    ) {
      try {
        if (processor !== boundProcessor) {
          releaseProcessor();
          boundProcessor = processor;
          const signal: AbortSignal | undefined = processor.abortController?.signal;
          const abort = () => {
            runtime.stopGeneration(processor.messageId);
            releaseProcessor();
          };
          if (signal?.aborted) {
            abort();
            return;
          }
          signal?.addEventListener('abort', abort, { once: true });
          detachAbort = () => signal?.removeEventListener('abort', abort);
        }
        runtime.stream((processor.continueMessage ?? '') + text, processor.messageId, processor.type);
      } catch (error) {
        // Extension/UI failures must not break the main model's streaming reader.
        runtime.cancelAll();
        integration.error(error);
      }
    }
  });
  on('GENERATION_STOPPED', () => runtime.stopGeneration(current().streamingProcessor?.messageId));
  on('CHARACTER_MESSAGE_RENDERED', releaseProcessor);
  for (const event of [
    'CHAT_CHANGED',
    'CHAT_CREATED',
    'CHAT_DELETED',
    'CHARACTER_DELETED',
    'MESSAGE_DELETED',
    'MESSAGE_SWIPED',
    'MESSAGE_SWIPE_DELETED',
  ])
    on(event, () => runtime.cancelAll());
  on('MESSAGE_EDITED', (id: number) => runtime.invalidate(id));
  return runtime;
}

export function bindSplitSettings(settings: SplitSettings, save: () => void, cancel: () => void): void {
  // Flat defaults also cover older installations without resetting their saved prompts/profile.
  for (const [key, value] of Object.entries(DEFAULT_SPLIT_SETTINGS)) {
    if ((settings as any)[key] === undefined) (settings as any)[key] = value;
  }
  const root = $('.magic-translation-settings');
  const refresh = () => root.find('.split_translation_options :input').prop('disabled', !settings.splitTranslation);
  root
    .find('.split_translation')
    .prop('checked', settings.splitTranslation)
    .on('change', function () {
      cancel();
      settings.splitTranslation = $(this).prop('checked');
      refresh();
      save();
    });
  const fields = {
    split_chunk_chars: 'splitChunkChars',
    split_concurrency: 'splitConcurrency',
    split_context_chars: 'splitContextChars',
  } as const;
  for (const [selector, key] of Object.entries(fields)) {
    root
      .find(`.${selector}`)
      .val(settings[key])
      .on('change', function () {
        cancel();
        const value = Number($(this).val());
        const options = normalizeSplitOptions({
          chunkChars: key === 'splitChunkChars' ? value : settings.splitChunkChars,
          concurrency: key === 'splitConcurrency' ? value : settings.splitConcurrency,
          contextChars: key === 'splitContextChars' ? value : settings.splitContextChars,
          boundary: settings.splitBoundary,
        });
        settings.splitChunkChars = options.chunkChars;
        settings.splitConcurrency = options.concurrency;
        settings.splitContextChars = options.contextChars;
        $(this).val(settings[key]);
        save();
      });
  }
  root
    .find('.split_boundary')
    .val(settings.splitBoundary)
    .on('change', function () {
      cancel();
      settings.splitBoundary = normalizeSplitOptions({ boundary: $(this).val() as SplitBoundary }).boundary;
      save();
    });
  refresh();
}
