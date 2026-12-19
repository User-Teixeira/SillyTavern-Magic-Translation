import { extensionName, st_updateMessageBlock } from './config.js';
import { sendGenerateRequest } from './generate.js';
import { ExtensionResources } from './resources.js';
import { syncTranslationToSwipe } from './message-state.js';
import { SplitRuntime, SplitMessage } from './split-runtime.js';
import { bindSplitSettings, installSplitTranslation } from './split-integration.js';
import { createSplitContext } from './split-context.js';
import { referenceText } from './tag-protection.js';
import { renderPromptTemplate } from './prompt.js';
import { DEFAULT_PROMPT, readSettings, TranslationSettings } from './settings.js';

const resources = new ExtensionResources();
let settings: TranslationSettings;
let runtime: SplitRuntime | undefined;
let initialization: Promise<void> | undefined;
const controllers = new Map<number, AbortController>();
const ownDisplays = new WeakMap<object, { swipe: unknown; text: string }>();
const current = () => SillyTavern.getContext() as any;

function notify(type: string, text: string): void {
  const toast = (globalThis as any).toastr;
  if (toast?.[type]) toast[type](text);
  else console.warn('Magic Translation:', text);
}
function automatic(message: SplitMessage): boolean {
  return settings.autoMode === 'both' || settings.autoMode === (message.is_user ? 'inputs' : 'responses');
}
function button(id: number, active: boolean): void {
  $(`#chat .mes[mesid="${id}"] .mes_magic_translation_button`)
    .toggleClass('fa-globe', !active)
    .toggleClass('fa-circle-stop', active)
    .attr('title', active ? 'Stop Translation' : 'Magic Translate');
}
function persist(): void {
  current().saveSettingsDebounced?.();
}
function makeTranslator(id: number) {
  const options = { ...settings };
  const chat = current().chat;
  const previous = chat.slice(Math.max(0, id - 2), id).map((message: any) => ({
    mes: referenceText(typeof message.mes === 'string' ? message.mes : ''),
    name: message.name,
    is_user: message.is_user,
    is_system: message.is_system,
  }));
  const nextContext = createSplitContext(previous, options.splitContextChars, options.splitUseContext);
  return async (source: string, prior: string, signal: AbortSignal, preview?: (text: string) => void) => {
    const prompt = renderPromptTemplate(options.prompt, source, nextContext(prior).previousSource);
    const response = await sendGenerateRequest(
      options.profile,
      prompt,
      signal,
      preview &&
        ((text) => {
          if (!options.filterCodeBlock) return preview(text);
          // Hide the wrapper while its opening language label or closing fence is incomplete.
          const body = text.replace(/^\s*`{1,3}[^`\n]*?(?:\n|$)/, '');
          preview(body.replace(/\n?`{1,3}\s*$/, '').trimStart());
        }),
    );
    if (signal.aborted || response === null) return null;
    if (!options.filterCodeBlock) return response;
    const match = response.match(/^(?:[^`]*?)\n?```[^\n]*\n([\s\S]*?)```(?![\s\S]*```)/);
    return match ? match[1].trim() : response;
  };
}
async function saveTranslation(id: number, text: string): Promise<void> {
  const ctx = current();
  const message = ctx.chat[id];
  if (!message) return;
  if (!message.extra || typeof message.extra !== 'object') message.extra = {};
  Object.defineProperty(message.extra, 'display_text', {
    value: text,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  message.extra.magic_translation = true;
  ownDisplays.set(message, { swipe: message.swipe_id, text });
  syncTranslationToSwipe(message);
  st_updateMessageBlock(id, message);
  await ctx.saveChat();
}
function completed(id: number, auto: boolean): void {
  const ctx = current();
  const type = ctx.chat[id]?.is_user ? 'userInput' : 'incomingMessage';
  const data = { messageId: id, type, auto };
  ctx.eventSource.emit('magic_translation_done', data);
  ctx.eventSource.emit(
    type === 'userInput' ? 'magic_translation_user_message' : 'magic_translation_character_message',
    data,
  );
}
function hasOwnTranslation(message: any): boolean {
  if (typeof message.extra?.display_text !== 'string') return false;
  const owned = ownDisplays.get(message);
  return owned
    ? owned.swipe === message.swipe_id && message.extra.display_text === owned.text
    : message.extra.magic_translation === true;
}
async function translateButton(id: number): Promise<void> {
  const message = current().chat[id];
  if (!message || !runtime) return;
  if (runtime.stop(id)) return;
  if (hasOwnTranslation(message)) {
    delete message.extra.display_text;
    delete message.extra.magic_translation;
    ownDisplays.delete(message);
    syncTranslationToSwipe(message);
    st_updateMessageBlock(id, message);
    await current().saveChat();
    return;
  }
  if (await runtime.translate(id)) completed(id, false);
}
async function initialize(token: number): Promise<void> {
  const ctx = current();
  settings = readSettings(ctx.extensionSettings.magicTranslation);
  ctx.extensionSettings.magicTranslation = settings;
  persist();
  const html = await ctx.renderExtensionTemplateAsync(`third-party/${extensionName}`, 'templates/settings');
  if (!resources.isCurrent(token)) return;
  $('#extensions_settings').append(html);
  const root = $('.magic-translation-settings');
  const refreshProfiles = () => {
    const select = root.find('.profile').empty().append($('<option>').val('').text('Select a Connection Profile'));
    const profiles =
      current().ConnectionManagerRequestService.getSupportedProfiles?.() ??
      current().extensionSettings.connectionManager?.profiles ??
      [];
    for (const profile of [...profiles].sort((a: any, b: any) =>
      String(a.name ?? a.id).localeCompare(String(b.name ?? b.id)),
    ))
      select.append(
        $('<option>')
          .val(profile.id)
          .text(profile.name ?? profile.id),
      );
    select.val(settings.profile);
  };
  refreshProfiles();
  root.find('.profile').on('change', function () {
    runtime?.cancelAll();
    settings.profile = String($(this).val() ?? '');
    persist();
  });
  root
    .find('.prompt')
    .val(settings.prompt)
    .on('change', function () {
      runtime?.cancelAll();
      settings.prompt = String($(this).val() ?? '');
      persist();
    });
  root
    .find('.filter_code_block')
    .prop('checked', settings.filterCodeBlock)
    .on('change', function () {
      runtime?.cancelAll();
      settings.filterCodeBlock = $(this).prop('checked');
      persist();
    });
  root
    .find('.stream_translation')
    .prop('checked', settings.streamTranslation === true)
    .on('change', function () {
      runtime?.cancelAll();
      settings.streamTranslation = $(this).prop('checked');
      persist();
    });
  root
    .find('.auto_mode')
    .val(settings.autoMode)
    .on('change', function () {
      runtime?.cancelAll();
      settings.autoMode = $(this).val() as TranslationSettings['autoMode'];
      persist();
    });
  root.find('.restore_default').on('click', async () => {
    if (
      !(await current().Popup.show.confirm('Restore default prompt?', 'Restore Default')) ||
      !resources.isCurrent(token)
    )
      return;
    runtime?.cancelAll();
    settings.prompt = DEFAULT_PROMPT;
    root.find('.prompt').val(DEFAULT_PROMPT);
    persist();
  });
  root.find('.redirect_sys_settings').on('click', () => $('#sys-settings-button .drawer-toggle').trigger('click'));
  bindSplitSettings(settings, persist, () => runtime?.cancelAll());
  runtime = installSplitTranslation({
    resources,
    settings: () => settings,
    automatic,
    translator: makeTranslator,
    controllers,
    button,
    save: saveTranslation,
    done: (id, auto) => {
      if (auto) completed(id, true);
    },
    error: (error) => {
      console.error('Magic Translation failed', error);
      notify('error', 'Translation failed. Use the message button to retry.');
    },
  });
  $('#message_template .mes_buttons .extraMesButtons').prepend(
    '<div title="Magic Translate" class="mes_button mes_magic_translation_button fa-solid fa-globe interactable" tabindex="0"></div>',
  );
  $(document).on('click.magicTranslation', '#chat .mes_magic_translation_button', function () {
    void translateButton(Number($(this).closest('.mes').attr('mesid'))).catch((error) =>
      notify('error', String(error)),
    );
  });
  const events = ctx.eventTypes ?? ctx.event_types ?? {};
  if (events.MESSAGE_UPDATED)
    resources.listen(ctx.eventSource, events.MESSAGE_UPDATED, (id: number) => {
      const message = current().chat[id];
      if (!message || !hasOwnTranslation(message)) return;
      // ST renders the edited source before this event. Keep the saved translation visible,
      // but leave an open editor (including auto-save) under ST's control.
      if (
        document.querySelector(`#chat .mes[mesid="${id}"] .edit_textarea, #chat .mes[mesid="${id}"] .mes_edit_textarea`)
      )
        return;
      st_updateMessageBlock(id, message);
    });
  for (const name of ['CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED'])
    if (events[name])
      resources.listen(
        ctx.eventSource,
        events[name],
        async (id: number) => {
          if (runtime?.rendered(id)) await runtime.wait(id);
        },
        true,
      );
  for (const name of ['CONNECTION_PROFILE_CREATED', 'CONNECTION_PROFILE_UPDATED', 'CONNECTION_PROFILE_DELETED'])
    if (events[name]) resources.listen(ctx.eventSource, events[name], refreshProfiles);
}
export function onDisable(): void {
  runtime?.cancelAll();
  resources.dispose();
  runtime = undefined;
  controllers.clear();
  $(document).off('.magicTranslation');
  $('.magic-translation-settings, .mes_magic_translation_button').remove();
}
export const onDelete = onDisable;
export async function onEnable(): Promise<void> {
  if (initialization) {
    await initialization;
    if (resources.active) return;
  }
  if (resources.active) return;
  if (!current().ConnectionManagerRequestService) {
    notify('error', 'Update SillyTavern to use Connection Profiles.');
    return;
  }
  const token = resources.begin();
  const instanceKey = Symbol.for('SillyTavern.MagicTranslation.instance');
  const global = globalThis as any;
  if (global[instanceKey]?.dispose !== onDisable) global[instanceKey]?.dispose?.();
  global[instanceKey] = { dispose: onDisable };
  resources.add(() => {
    if (global[instanceKey]?.dispose === onDisable) delete global[instanceKey];
  });
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', onDisable);
    resources.add(() => window.removeEventListener('beforeunload', onDisable));
  }
  const work = initialize(token).catch((error) => {
    if (resources.isCurrent(token)) {
      onDisable();
      notify('error', String(error));
    }
  });
  initialization = work;
  try {
    await work;
  } finally {
    if (initialization === work) initialization = undefined;
  }
}
void onEnable();
