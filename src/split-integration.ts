import { context, st_updateMessageBlock } from './config.js';
import { SplitRuntime } from './split-runtime.js';
import { normalizeSplitOptions, SplitBoundary } from './split-translation.js';
import { ExtensionResources } from './resources.js';
import { chatIdentity } from './message-state.js';
import { InlinePreview } from './inline-preview.js';
import type { SplitSettings } from './settings.js';

interface Integration {
  resources: ExtensionResources;
  settings: () => SplitSettings;
  automatic: (message: any) => boolean;
  translator: (id: number) => import('./split-translation.js').SplitCallbacks['translate'];
  controllers: Map<number, AbortController>;
  button: (id: number, translating: boolean) => void;
  save: (id: number, text: string) => Promise<void>;
  done: (id: number, automatic: boolean) => void;
  error: (error: unknown) => void;
}

export function installSplitTranslation(integration: Integration): SplitRuntime {
  const current = () => SillyTavern.getContext() as any;
  const inline = new InlinePreview({
    current,
    format: (text, message, id) =>
      current().messageFormatting?.(text, message.name, message.is_system, message.is_user, id, {}, false),
    refresh: (id) => {
      const message = current().chat[id];
      if (message) st_updateMessageBlock(id, message);
    },
  });
  integration.resources.add(() => inline.dispose());
  const runtime = new SplitRuntime({
    enabled: () => integration.resources.active,
    automatic: integration.automatic,
    options: () => {
      const settings = integration.settings();
      return {
        streaming: settings.streamTranslation,
        ...normalizeSplitOptions({
          chunkChars: settings.splitChunkChars,
          concurrency: settings.splitConcurrency,
          contextChars: settings.splitUseContext ? settings.splitContextChars : 0,
          boundary: settings.splitBoundary,
        }),
      };
    },
    chatId: () => chatIdentity(current()),
    message: (id) => current().chat[id],
    source: (message) => message.mes,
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
    preview: (id, _text, _status, view) => {
      if (view) inline.update(id, view.text, view.pendingParts, view.totalParts);
    },
    clearPreview: (id) => inline.clear(id),
    save: async (id, text) => {
      await integration.save(id, text);
      inline.commit(id, text);
    },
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
    if (!integration.resources.active) return;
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
        const source = (processor.continueMessage ?? '') + text;
        runtime.stream(source, processor.messageId, processor.type);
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
  return runtime;
}

export function bindSplitSettings(settings: SplitSettings, save: () => void, cancel: () => void): void {
  const root = $('.magic-translation-settings');
  const refresh = () => root.find('.split_context_chars').prop('disabled', !settings.splitUseContext);
  root
    .find('.split_use_context')
    .prop('checked', settings.splitUseContext)
    .on('change', function () {
      cancel();
      settings.splitUseContext = $(this).prop('checked');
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
