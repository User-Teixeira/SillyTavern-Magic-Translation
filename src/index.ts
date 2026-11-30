import { ExtensionSettingsManager, buildPresetSelect } from 'sillytavern-utils-lib';
import { context, extensionName, st_updateMessageBlock } from './config.js';
import { sendGenerateRequest } from './generate.js';
import { EventNames } from 'sillytavern-utils-lib/types';
import { AutoModeOptions } from 'sillytavern-utils-lib/types/translate';
import { name1, st_echo } from 'sillytavern-utils-lib/config';
import { languageCodes } from './types/types.js';
import { renderPromptTemplate } from './prompt.js';
import {
  bindSplitSettings,
  DEFAULT_SPLIT_SETTINGS,
  installSplitTranslation,
  SplitSettings,
} from './split-integration.js';
import { SplitRuntime } from './split-runtime.js';
import { ExtensionResources } from './resources.js';
import { chatIdentity, syncTranslationToSwipe } from './message-state.js';
// This import is resolved from dist/index.js at runtime by SillyTavern.
// @ts-ignore
import { getRegexedString, regex_placement } from '../../../regex/engine.js';

interface PromptPreset {
  content: string;
  filterCodeBlock: boolean;
}

interface ExtensionSettings extends SplitSettings {
  version: string;
  formatVersion: string;
  profile: string;
  targetLanguage: string;
  internalLanguage: string;
  autoMode: AutoModeOptions;
  promptPreset: string;
  promptPresets: Record<string, PromptPreset>;
  inputPrompt: string;
  inputFilterCodeBlock: boolean;
}

const VERSION = '0.1.1';
const FORMAT_VERSION = 'F_1.0';

const DEFAULT_PROMPT = `# Task: Translate Text

You are an expert multilingual translator. Your task is to translate the user's text into {{language}} accurately, preserving the original markdown formatting.

## Context: Previous Messages
{{#each (slice chat -3)}}
**Message {{add @index 1}}:**
> {{this.name}}: {{this.mes}}

{{/each}}

## Perspective
{{name}}

## Text to Translate
\`\`\`
{{prompt}}
\`\`\`

## Instructions
1.  Translate the "Text to Translate" into **{{language}}**.
2.  Preserve all markdown formatting (headings, lists, bold, etc.).
3.  Your response **must** only contain the translated text, enclosed in a single markdown code block.

Important: Your response must follow this exact format with the translation enclosed in code blocks (\`\`\`).`;

const DEFAULT_INPUT_PROMPT = `# Task: Translate User Input

Translate the following user-written text into {{language}}. Preserve its meaning, tone, and markdown formatting. Do not answer or continue the text.

## Text to Translate
\`\`\`
{{prompt}}
\`\`\`

Return only the translated text enclosed in a single markdown code block.`;

const defaultSettings: ExtensionSettings = {
  version: VERSION,
  formatVersion: FORMAT_VERSION,
  profile: '',
  targetLanguage: 'en',
  internalLanguage: 'en',
  autoMode: AutoModeOptions.NONE,
  promptPreset: 'default',
  promptPresets: {
    default: {
      content: DEFAULT_PROMPT,
      filterCodeBlock: true,
    },
  },
  inputPrompt: DEFAULT_INPUT_PROMPT,
  inputFilterCodeBlock: true,
  ...DEFAULT_SPLIT_SETTINGS,
};

// Keys for extension settings
const EXTENSION_KEY = 'magicTranslation';

// Abort controllers for message translations that are currently being generated.
const messageTranslationControllers = new Map<number, AbortController>();
let splitRuntime: SplitRuntime | undefined;
const resources = new ExtensionResources();
const pendingTextRequests = new Set<AbortController>();
let initialization: Promise<void> | undefined;
let initialized = false;

function abortTranslations(): void {
  splitRuntime?.cancelAll();
  for (const [id, controller] of messageTranslationControllers) {
    controller.abort();
    setTranslationButtonState(id, false);
  }
  messageTranslationControllers.clear();
  for (const controller of pendingTextRequests) controller.abort();
  pendingTextRequests.clear();
}

function isEnabled(): boolean {
  return (
    resources.active &&
    !SillyTavern.getContext().extensionSettings.disabledExtensions?.includes(`third-party/${extensionName}`)
  );
}

function listen(event: string, callback: (...args: any[]) => any, first = false): void {
  resources.listen(context.eventSource, event, (...args) => (isEnabled() ? callback(...args) : undefined), first);
}

const settingsManager = new ExtensionSettingsManager<ExtensionSettings>(EXTENSION_KEY, defaultSettings);

const incomingTypes = [AutoModeOptions.RESPONSES, AutoModeOptions.BOTH];
const outgoingTypes = [AutoModeOptions.INPUT, AutoModeOptions.BOTH];

function setTranslationButtonState(messageId: number, isTranslating: boolean): void {
  const button = $(`#chat .mes[mesid="${messageId}"] .mes_magic_translation_button`);
  button
    .toggleClass('fa-globe', !isTranslating)
    .toggleClass('fa-circle-stop', isTranslating)
    .toggleClass('magic_translation_stop_button', isTranslating)
    .attr('title', isTranslating ? 'Stop Translation' : 'Magic Translate');
}

function stopMessageTranslation(messageId: number): boolean {
  if (splitRuntime?.stop(messageId)) {
    st_echo('warning', 'Translation stopped');
    return true;
  }
  const controller = messageTranslationControllers.get(messageId);
  if (!controller) {
    return false;
  }

  controller.abort();
  messageTranslationControllers.delete(messageId);
  setTranslationButtonState(messageId, false);
  st_echo('warning', 'Translation stopped');
  return true;
}

/**
 * Apply the same regex scripts that SillyTavern uses for outgoing prompts.
 * The raw `message.mes` value can still contain content excluded from model
 * context, so it must not be sent directly for translation.
 */
function getMessageTextForTranslation(message: any, depth = 0): string {
  if (!message || typeof message.mes !== 'string') {
    return '';
  }

  const placement = message.is_user ? regex_placement.USER_INPUT : regex_placement.AI_OUTPUT;
  return getRegexedString(message.mes, placement, {
    characterOverride: message.name,
    isPrompt: true,
    depth,
  });
}

async function initUI(token: number) {
  if (!context.extensionSettings.connectionManager) {
    st_echo('error', 'Connection Manager is required to use Magic Translation');
    return;
  }

  await initSettings(token);
  if (!resources.isCurrent(token)) return;
  splitRuntime = installSplitTranslation({
    resources,
    settings: () => settingsManager.getSettings(),
    automatic: () => isEnabled() && incomingTypes.includes(settingsManager.getSettings().autoMode),
    filter: getMessageTextForTranslation,
    translator: createSplitTranslator,
    controllers: messageTranslationControllers,
    button: setTranslationButtonState,
    save: async (id, text) => {
      const message = SillyTavern.getContext().chat[id];
      if (typeof message.extra !== 'object' || message.extra === null) message.extra = {};
      message.extra.display_text = text;
      syncTranslationToSwipe(message);
      st_updateMessageBlock(id, message);
      await context.saveChat();
    },
    done: (messageId, automatic) => {
      if (!automatic) return; // Manual button/command callers retain their existing event behavior.
      const data = { messageId, type: 'incomingMessage', auto: true };
      context.eventSource.emit('magic_translation_done', data);
      context.eventSource.emit('magic_translation_character_message', data);
    },
    error: (error) => {
      console.error('Split translation failed', error);
      st_echo('error', 'Split translation failed. The original message was kept; use the translate button to retry.');
    },
  });

  const showTranslateButton = $(
    `<div title="Magic Translate" class="mes_button mes_magic_translation_button fa-solid fa-globe interactable" tabindex="0"></div>`,
  );
  $('#message_template .mes_buttons .extraMesButtons').prepend(showTranslateButton);

  $(document)
    .off('click.magicTranslation')
    .on('click.magicTranslation', '#chat .mes_magic_translation_button', async function () {
      if (!isEnabled()) return;
      const messageBlock = $(this).closest('.mes');
      const messageId = Number(messageBlock.attr('mesid'));
      const message = context.chat[messageId];
      if (!message) {
        st_echo('error', `Could not find message with id ${messageId}`);
        return;
      }
      if (stopMessageTranslation(messageId)) {
        return;
      }
      if (message?.extra?.display_text) {
        delete message.extra.display_text;
        syncTranslationToSwipe(message);
        st_updateMessageBlock(messageId, message);
        await context.saveChat();
        return;
      }
      const translated = await generateMessage(messageId, 'incomingMessage');
      if (!translated) {
        return;
      }
      const eventData = {
        messageId,
        type: 'incomingMessage',
        auto: false,
      };
      context.eventSource.emit('magic_translation_done', eventData);
      context.eventSource.emit('magic_translation_character_message', eventData);
    });

  const settings = settingsManager.getSettings();
  listen(EventNames.MESSAGE_UPDATED, async (messageId: number) => {
    if (incomingTypes.includes(settings.autoMode)) {
      if (splitRuntime?.rendered(messageId)) {
        await splitRuntime.wait(messageId);
        return;
      }
      const translated = await generateMessage(messageId, 'incomingMessage');
      if (!translated) {
        return;
      }
      context.eventSource.emit('magic_translation_done', {
        messageId,
        type: 'incomingMessage',
        auto: true,
      });
    }
  });
  listen(EventNames.IMPERSONATE_READY, async (text: string) => {
    if (outgoingTypes.includes(settings.autoMode)) {
      const translated = await generateMessage(-1, 'impersonate', text);
      if (!translated) {
        return;
      }
      const eventData = {
        messageId: text,
        type: 'impersonate',
        auto: true,
      };
      context.eventSource.emit('magic_translation_done', eventData);
      context.eventSource.emit('magic_translation_impersonate', eventData);
    }
  });

  // @ts-ignore
  listen(
    EventNames.CHARACTER_MESSAGE_RENDERED,
    async (messageId: number) => {
      if (incomingTypes.includes(settings.autoMode)) {
        if (splitRuntime?.rendered(messageId)) {
          await splitRuntime.wait(messageId);
          return;
        }
        const translated = await generateMessage(messageId, 'incomingMessage');
        if (!translated) {
          return;
        }
        const eventData = {
          messageId,
          type: 'incomingMessage',
          auto: true,
        };
        context.eventSource.emit('magic_translation_done', eventData);
        context.eventSource.emit('magic_translation_character_message', eventData);
      }
    },
    true,
  );
  // @ts-ignore
  listen(
    EventNames.USER_MESSAGE_RENDERED,
    async (messageId: number) => {
      if (outgoingTypes.includes(settings.autoMode)) {
        const translated = await generateMessage(messageId, 'userInput');
        if (!translated) {
          return;
        }
        const eventData = {
          messageId,
          type: 'userInput',
          auto: true,
        };
        context.eventSource.emit('magic_translation_done', eventData);
        context.eventSource.emit('magic_translation_user_message', eventData);
      }
    },
    true,
  );

  const eventTypes = (SillyTavern.getContext() as any).eventTypes ?? {};
  for (const name of [
    'CHAT_CHANGED',
    'CHAT_CREATED',
    'CHAT_DELETED',
    'MESSAGE_DELETED',
    'MESSAGE_SWIPED',
    'MESSAGE_SWIPE_DELETED',
  ]) {
    if (eventTypes[name]) listen(eventTypes[name], abortTranslations);
  }
  if (eventTypes.MESSAGE_EDITED)
    listen(eventTypes.MESSAGE_EDITED, (id: number) => {
      messageTranslationControllers.get(id)?.abort();
      messageTranslationControllers.delete(id);
      setTranslationButtonState(id, false);
    });

  const extensionsMenu = document.querySelector('#extensionsMenu');
  const magicTranslateWandContainer = document.createElement('div');
  magicTranslateWandContainer.id = 'magic_translate_wand_container';
  magicTranslateWandContainer.className = 'extension_container';
  extensionsMenu?.appendChild(magicTranslateWandContainer);
  const buttonHtml = await context.renderExtensionTemplateAsync(`third-party/${extensionName}`, 'templates/buttons');
  if (!resources.isCurrent(token)) return;
  magicTranslateWandContainer.insertAdjacentHTML('beforeend', buttonHtml);
  extensionsMenu?.querySelector('#magic_translate_input')?.addEventListener('click', async () => {
    if (!isEnabled()) return;
    const sendTextarea = document.querySelector('#send_textarea') as HTMLTextAreaElement;
    if (sendTextarea) {
      const selectionStart = sendTextarea.selectionStart;
      const selectionEnd = sendTextarea.selectionEnd;
      const selectedText = sendTextarea.value.substring(selectionStart, selectionEnd);
      const originalValue = sendTextarea.value;
      const originalChat = chatIdentity(SillyTavern.getContext());
      const controller = new AbortController();
      pendingTextRequests.add(controller);

      let textToTranslate = sendTextarea.value;
      let isSelection = false;

      if (selectedText) {
        textToTranslate = selectedText;
        isSelection = true;
      }

      const settings = settingsManager.getSettings();
      let translatedText: string | null;
      try {
        translatedText = await translateText(
          textToTranslate,
          undefined,
          settings.internalLanguage,
          undefined,
          undefined,
          {},
          {
            content: settings.inputPrompt,
            filterCodeBlock: settings.inputFilterCodeBlock,
          },
          controller.signal,
        );
      } finally {
        pendingTextRequests.delete(controller);
      }

      if (
        translatedText &&
        resources.isCurrent(token) &&
        !controller.signal.aborted &&
        chatIdentity(SillyTavern.getContext()) === originalChat &&
        sendTextarea.value === originalValue
      ) {
        if (isSelection) {
          const fullText = sendTextarea.value;
          sendTextarea.value =
            fullText.substring(0, selectionStart) + translatedText + fullText.substring(selectionEnd);
        } else {
          sendTextarea.value = translatedText;
        }
        sendTextarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
  });
}

async function initSettings(token: number) {
  const settings = settingsManager.getSettings();

  const extendedLanguageCodes = Object.entries(languageCodes).reduce(
    (acc, [name, code]) => {
      // @ts-ignore
      acc[code] = { name: name, selected: code === settings.targetLanguage };
      return acc;
    },
    {} as Record<string, { name: string; selected: boolean }>,
  );

  const settingsHtml = await context.renderExtensionTemplateAsync(
    `third-party/${extensionName}`,
    'templates/settings',
    { languageCodes: extendedLanguageCodes },
  );
  if (!resources.isCurrent(token)) return;
  $('#extensions_settings').append(settingsHtml);

  const settingsElement = $('.magic-translation-settings');
  const promptElement = settingsElement.find('.prompt');
  const filterCodeBlockElement = settingsElement.find('.filter_code_block');
  const inputPromptElement = settingsElement.find('.input_prompt');
  const inputFilterCodeBlockElement = settingsElement.find('.input_filter_code_block');

  // Use buildPresetSelect for preset management
  buildPresetSelect('.magic-translation-settings select.prompt_preset', {
    initialValue: settings.promptPreset,
    initialList: Object.keys(settings.promptPresets),
    readOnlyValues: ['default'],
    onSelectChange: async (_previousValue, newValue) => {
      if (!resources.isCurrent(token)) return;
      const newPresetValue = newValue ?? 'default';
      settings.promptPreset = newPresetValue;
      const preset = settings.promptPresets[newPresetValue];

      promptElement.val(preset.content);
      filterCodeBlockElement.prop('checked', preset.filterCodeBlock);

      settingsManager.saveSettings();
    },
    create: {
      onBeforeCreate: () => resources.isCurrent(token),
      onAfterCreate: (value) => {
        if (!resources.isCurrent(token)) return;
        const currentPreset = settings.promptPresets[settings.promptPreset];
        settings.promptPresets[value] = {
          content: currentPreset.content,
          filterCodeBlock: currentPreset.filterCodeBlock,
        };
      },
    },
    rename: {
      onBeforeRename: () => resources.isCurrent(token),
      onAfterRename: (previousValue, newValue) => {
        if (!resources.isCurrent(token)) return;
        settings.promptPresets[newValue] = settings.promptPresets[previousValue];
        delete settings.promptPresets[previousValue];
      },
    },
    delete: {
      onBeforeDelete: () => resources.isCurrent(token),
      onAfterDelete: (value) => {
        if (!resources.isCurrent(token)) return;
        delete settings.promptPresets[value];
      },
    },
  });

  // Own these subscriptions: the host's handleDropdown() does not return a disposer.
  const profileElement = settingsElement.find('.profile');
  const refreshProfiles = () => {
    profileElement.empty().append($('<option>').val('').text('Select a Connection Profile'));
    const service = context.ConnectionManagerRequestService as any;
    const profiles = service.getSupportedProfiles?.() ?? context.extensionSettings.connectionManager?.profiles ?? [];
    for (const profile of [...profiles].sort((a: any, b: any) =>
      String(a.name ?? a.id).localeCompare(String(b.name ?? b.id)),
    )) {
      profileElement.append(
        $('<option>')
          .val(profile.id)
          .text(profile.name ?? profile.id),
      );
    }
    profileElement.val(settings.profile);
  };
  refreshProfiles();
  profileElement.on('change', () => {
    abortTranslations();
    settings.profile = String(profileElement.val() ?? '');
    settingsManager.saveSettings();
  });
  const profileEvents = (SillyTavern.getContext() as any).eventTypes ?? {};
  for (const name of ['CONNECTION_PROFILE_CREATED', 'CONNECTION_PROFILE_UPDATED', 'CONNECTION_PROFILE_DELETED']) {
    if (profileEvents[name])
      listen(profileEvents[name], () => {
        abortTranslations();
        refreshProfiles();
      });
  }

  const sysSettingsButton = $('#sys-settings-button .drawer-toggle');
  const redirectSysSettings = settingsElement.find('.redirect_sys_settings');
  redirectSysSettings.on('click', function () {
    sysSettingsButton.trigger('click');
  });

  promptElement.val(settings.promptPresets[settings.promptPreset].content);
  promptElement.on('change', function () {
    const template = promptElement.val() as string;
    settings.promptPresets[settings.promptPreset].content = template;
    settingsManager.saveSettings();
  });

  settingsElement.find('.restore_default').on('click', async function () {
    const confirm = await context.Popup.show.confirm('Restore default prompt?', 'Restore Default');
    if (!confirm || !resources.isCurrent(token)) return;

    promptElement.val(DEFAULT_PROMPT);
    settings.promptPresets[settings.promptPreset].content = DEFAULT_PROMPT;
    settingsManager.saveSettings();
  });

  filterCodeBlockElement.prop('checked', settings.promptPresets[settings.promptPreset].filterCodeBlock);
  filterCodeBlockElement.on('change', function () {
    const checked = filterCodeBlockElement.prop('checked');
    settings.promptPresets[settings.promptPreset].filterCodeBlock = checked;
    settingsManager.saveSettings();
  });

  inputPromptElement.val(settings.inputPrompt);
  inputPromptElement.on('change', function () {
    settings.inputPrompt = inputPromptElement.val() as string;
    settingsManager.saveSettings();
  });

  settingsElement.find('.restore_input_default').on('click', async function () {
    const confirm = await context.Popup.show.confirm('Restore default input prompt?', 'Restore Default');
    if (!confirm || !resources.isCurrent(token)) return;

    inputPromptElement.val(DEFAULT_INPUT_PROMPT);
    settings.inputPrompt = DEFAULT_INPUT_PROMPT;
    settingsManager.saveSettings();
  });

  inputFilterCodeBlockElement.prop('checked', settings.inputFilterCodeBlock);
  inputFilterCodeBlockElement.on('change', function () {
    settings.inputFilterCodeBlock = inputFilterCodeBlockElement.prop('checked');
    settingsManager.saveSettings();
  });

  const targetLanguageElement = settingsElement.find('.target_language');
  targetLanguageElement.val(settings.targetLanguage);
  targetLanguageElement.on('change', function () {
    const targetLanguage = targetLanguageElement.val() as string;
    settings.targetLanguage = targetLanguage;
    settingsManager.saveSettings();
  });

  const autoModeElement = settingsElement.find('.auto_mode');
  autoModeElement.val(settings.autoMode);
  autoModeElement.on('change', function () {
    splitRuntime?.cancelAll();
    const autoMode = autoModeElement.val() as string;
    settings.autoMode = autoMode as AutoModeOptions;
    settingsManager.saveSettings();
  });
  bindSplitSettings(
    settings,
    () => settingsManager.saveSettings(),
    () => splitRuntime?.cancelAll(),
  );
  settingsElement.on('change.magicTranslation', 'input,select,textarea', abortTranslations);
}

interface SplitPromptContext {
  text: string;
  previousSource: string;
  settings: ExtensionSettings;
  filteredMessage: any;
  filteredChat: any[];
}

/** Freeze settings and filtered history once per message, not once per chunk. */
function createSplitTranslator(messageId: number) {
  const settings = structuredClone(settingsManager.getSettings());
  const chat = SillyTavern.getContext().chat;
  const filteredChat = structuredClone(chat.slice(0, messageId))
    .map((message: any, index: number) => ({
      ...message,
      mes: getMessageTextForTranslation(message, messageId - index),
    }))
    .reverse();
  const filteredMessage = { ...structuredClone(chat[messageId]), mes: '' };
  const extraParams: Record<string, string> = {};
  filteredChat.forEach((message: any, index: number) => {
    extraParams[`chat_${index + 2}`] = message.mes;
  });
  return (text: string, previousSource: string, signal: AbortSignal) =>
    translateText(
      text,
      messageId,
      settings.targetLanguage,
      settings.profile,
      settings.promptPreset,
      { ...extraParams, chat_1: text },
      undefined,
      signal,
      { text, previousSource, settings, filteredMessage, filteredChat },
    );
}

async function translateText(
  text: string,
  messageId?: number,
  targetLanguage?: string,
  profileId?: string,
  preset?: string,
  extraParams: Record<string, string> = {},
  promptOverride?: PromptPreset,
  signal?: AbortSignal,
  splitContext?: SplitPromptContext,
): Promise<string | null> {
  if (!isEnabled()) return null;
  const settings = splitContext?.settings ?? settingsManager.getSettings();
  let selectedProfileId = profileId ?? settings.profile;

  if (profileId) {
    const profile = context.extensionSettings.connectionManager?.profiles.find(
      (p: any) => p.id === profileId || p.name === profileId,
    );
    if (profile) {
      selectedProfileId = profile.id;
    }
  }

  if (!selectedProfileId) {
    st_echo('warning', 'Select a connection profile');
    return null;
  }

  const selectedPresetName = preset ?? settings.promptPreset;
  const selectedPreset = promptOverride ?? settings.promptPresets[selectedPresetName];
  if (!selectedPreset || !selectedPreset.content) {
    st_echo('error', `Prompt preset "${selectedPresetName}" not found.`);
    return null;
  }

  const languageCode = targetLanguage ?? settings.targetLanguage;
  const languageText = Object.entries(languageCodes).find(([, code]) => code === languageCode)?.[0];
  if (!languageText) {
    st_echo('error', `Make sure language ${languageCode} is supported`);
    return null;
  }

  const sourceMessage = messageId !== undefined ? context.chat[messageId] : undefined;
  const filteredMessage = splitContext
    ? { ...splitContext.filteredMessage, mes: splitContext.text }
    : sourceMessage
      ? {
          ...structuredClone(sourceMessage),
          mes: getMessageTextForTranslation(sourceMessage, 0),
        }
      : undefined;
  const filteredChat =
    splitContext?.filteredChat ??
    (messageId !== undefined
      ? structuredClone(context.chat)
          .slice(0, messageId)
          .map((message: any, index: number) => ({
            ...message,
            mes: getMessageTextForTranslation(message, messageId - index),
          }))
          .reverse()
      : []);

  const allExtraParams: Record<string, any> = {
    prompt: filteredMessage?.mes ?? text,
    language: languageText,
    chat: filteredChat,
    name: filteredMessage?.name ?? name1,
    message: filteredMessage,
    ...(splitContext ? { previous_source: splitContext.previousSource } : {}),
    ...extraParams,
  };

  let renderedPrompt = renderPromptTemplate(
    selectedPreset.content,
    allExtraParams,
    (content) => context.substituteParams(content),
    Boolean(splitContext),
  );
  if (splitContext?.previousSource && !selectedPreset.content.includes('{{previous_source}}')) {
    renderedPrompt =
      '# Previous source — reference only, do not translate or answer\n' +
      JSON.stringify(splitContext.previousSource) +
      '\n\n# Current translation request\n' +
      renderedPrompt;
  }

  const ownedController = signal ? undefined : new AbortController();
  if (ownedController) pendingTextRequests.add(ownedController);
  const effectiveSignal = signal ?? ownedController!.signal;
  try {
    const response = await sendGenerateRequest(selectedProfileId, renderedPrompt, effectiveSignal);
    if (!isEnabled() || effectiveSignal.aborted) return null;
    if (!response) {
      return null;
    }

    let displayText = response;
    if (selectedPreset.filterCodeBlock) {
      const codeBlockMatch = response.match(/^(?:[^`]*?)\n?```[\s\S]*?\n([\s\S]*?)```(?![^`]*```)/);
      if (codeBlockMatch) {
        displayText = codeBlockMatch[1].trim();
      }
    }
    return displayText;
  } catch (error) {
    if (effectiveSignal.aborted) {
      return null;
    }
    console.error(error);
    st_echo('error', `Translation failed: ${error}`);
    return null;
  } finally {
    if (ownedController) pendingTextRequests.delete(ownedController);
  }
}

/**
 * @param messageId If type is 'impersonate', messageId is the message impersonate
 * @param type userInput: User sended message, incomingMessage: Message from LLM, impersonate: Message impersonate
 */
async function generateMessage(
  messageId: number,
  type: 'userInput' | 'incomingMessage' | 'impersonate',
  impersonatedText?: string,
): Promise<boolean> {
  if (!isEnabled()) return false;
  const token = resources.generation;
  const ownerChat = chatIdentity(SillyTavern.getContext());
  const originalDraft = type === 'impersonate' ? $('#send_textarea').val() : undefined;
  const settings = settingsManager.getSettings();
  const profileId = settings.profile;
  if (!profileId) {
    let warningMessage = 'Select a connection profile';

    // Improve warning message
    if (type === 'userInput' && outgoingTypes.includes(settings.autoMode)) {
      warningMessage += '. Or disable auto mode.';
    } else if (type === 'impersonate' && outgoingTypes.includes(settings.autoMode)) {
      warningMessage += '. Or disable auto mode.';
    } else if (type === 'incomingMessage' && incomingTypes.includes(settings.autoMode)) {
      warningMessage += '. Or disable auto mode.';
    }

    st_echo('warning', warningMessage);
    return false;
  }

  const message = type !== 'impersonate' ? context.chat[messageId] : undefined;
  const originalSource = message?.mes;
  const originalSwipe = message?.swipe_id;
  const originalDisplay = message?.extra?.display_text;
  if (!message && type !== 'impersonate') {
    st_echo('error', `Could not find message with id ${messageId}`);
    return false;
  }
  if (messageTranslationControllers.has(messageId) && message) {
    st_echo('warning', 'Translation is already in progress');
    return false;
  }
  if (type === 'incomingMessage' && settings.splitTranslation && splitRuntime) {
    return splitRuntime.translate(messageId);
  }

  const languageCode = type === 'userInput' ? settings.internalLanguage : settings.targetLanguage;

  const extraParams: Record<string, string> = {};

  if (message) {
    // When a message is selected, iterate backwards from the messageId
    for (let i = 0; i <= messageId; i++) {
      const currentMessage = context.chat[messageId - i];
      if (currentMessage) {
        extraParams[`chat_${i + 1}`] = getMessageTextForTranslation(currentMessage, i);
      }
    }
  } else {
    // Keep original behavior for impersonate mode (no specific message selected)
    for (let i = 0; i < context.chat.length; i++) {
      const chatMessage = context.chat[context.chat.length - 1 - i];
      if (chatMessage) {
        extraParams[`chat_${i + 1}`] = getMessageTextForTranslation(chatMessage, i);
      }
    }
  }

  const controller = message ? new AbortController() : undefined;
  if (controller) {
    messageTranslationControllers.set(messageId, controller);
    setTranslationButtonState(messageId, true);
  }
  try {
    const displayText = await translateText(
      message?.mes ?? impersonatedText ?? String(messageId),
      type === 'impersonate' ? undefined : messageId,
      languageCode,
      undefined, // Use default profile from settings
      undefined, // Use default preset from settings
      extraParams,
      undefined,
      controller?.signal,
    );

    if (
      !displayText ||
      controller?.signal.aborted ||
      !resources.isCurrent(token) ||
      chatIdentity(SillyTavern.getContext()) !== ownerChat ||
      (message &&
        (SillyTavern.getContext().chat[messageId] !== message ||
          message.swipe_id !== originalSwipe ||
          message.extra?.display_text !== originalDisplay ||
          message.mes !== originalSource))
    ) {
      return false;
    }

    if (message) {
      if (type === 'userInput') {
        message.mes = displayText;
      } else {
        if (typeof message.extra !== 'object') {
          message.extra = {};
        }
        message.extra.display_text = displayText;
      }
      syncTranslationToSwipe(message);
      st_updateMessageBlock(messageId, message);
      await context.saveChat();
    } else {
      if ($('#send_textarea').val() !== originalDraft) return false;
      $('#send_textarea').val(displayText);
      document.querySelector('#send_textarea')?.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  } catch (error) {
    if (controller?.signal.aborted) {
      return false;
    }
    console.error(error);
    st_echo('error', `Translation failed: ${error}`);
    return false;
  } finally {
    if (controller && messageTranslationControllers.get(messageId) === controller) {
      messageTranslationControllers.delete(messageId);
      setTranslationButtonState(messageId, false);
    }
  }
}

async function main(token: number) {
  await initUI(token);
  if (!resources.isCurrent(token)) return;

  // Register the magic-translate slash command
  registerCommand(
    context.SlashCommand.fromProps({
      name: 'magic-translate',
      callback: async (args: any, value: String) => {
        // Default to -1 (the latest message) if no value is provided
        const messageId = value ? Number(value.toString()) : -1;
        if (isNaN(messageId)) {
          return 'Invalid message ID. Please provide a valid number or -1 for the latest message.';
        }

        try {
          let actualMessageId = messageId;
          // If messageId is -1, get the latest message ID
          if (messageId === -1) {
            actualMessageId = context.chat.length - 1;
          }

          await generateMessage(actualMessageId, 'incomingMessage');
          return `Message ${messageId === -1 ? 'latest' : messageId} has been translated.`;
        } catch (error) {
          console.error(error);
          return `Failed to translate message ${messageId === -1 ? 'latest' : messageId}: ${error}`;
        }
      },
      returns: 'confirmation of translation',
      unnamedArgumentList: [
        context.SlashCommandArgument.fromProps({
          description: 'the ID of the message to translate (use -1 for latest message)',
          typeList: [context.ARGUMENT_TYPE.NUMBER],
          isRequired: false,
        }),
      ],
      helpString: `
      <div>
        Translates a message with the specified ID using Magic Translation.
        If no ID is provided or ID is -1, the latest message will be translated.
      </div>
      <div>
        <strong>Examples:</strong>
        <ul>
          <li>
            <pre><code class="language-stscript">/magic-translate</code></pre>
            translates the latest message
          </li>
          <li>
            <pre><code class="language-stscript">/magic-translate -1</code></pre>
            also translates the latest message
          </li>
          <li>
            <pre><code class="language-stscript">/magic-translate 5</code></pre>
            translates the message with ID 5
          </li>
        </ul>
      </div>
    `,
    }),
  );

  registerCommand(
    context.SlashCommand.fromProps({
      name: 'magic-translate-text',
      callback: async (args: { target?: string; profile?: string; preset?: string }, value: string) => {
        if (!value) {
          return 'Please provide the text to translate.';
        }

        try {
          const translatedText = await translateText(value, undefined, args.target, args.profile, args.preset);
          return translatedText ?? 'Translation failed.';
        } catch (error) {
          console.error(error);
          return `Failed to translate text: ${error}`;
        }
      },
      returns: 'translated text',
      unnamedArgumentList: [
        context.SlashCommandArgument.fromProps({
          description: 'the text to translate',
          typeList: [context.ARGUMENT_TYPE.STRING],
          isRequired: true,
        }),
      ],
      namedArgumentList: [
        context.SlashCommandNamedArgument.fromProps({
          name: 'target',
          description: 'the target language code',
          typeList: [context.ARGUMENT_TYPE.STRING],
          enumList: Object.values(languageCodes),
          isRequired: false,
        }),
        context.SlashCommandNamedArgument.fromProps({
          name: 'profile',
          description: 'the connection profile to use',
          typeList: [context.ARGUMENT_TYPE.STRING],
          isRequired: false,
        }),
        context.SlashCommandNamedArgument.fromProps({
          name: 'preset',
          description: 'the prompt preset to use',
          typeList: [context.ARGUMENT_TYPE.STRING],
          isRequired: false,
        }),
      ],
      helpString: `
      <div>
        Translates the given text using Magic Translation.
      </div>
      <div>
        <strong>Example:</strong>
        <ul>
          <li>
            <pre><code class="language-stscript">/magic-translate-text Hello world</code></pre>
            translates "Hello world" to the default target language.
          </li>
          <li>
            <pre><code class="language-stscript">/magic-translate-text target="es" Hello world</code></pre>
            translates "Hello world" to Spanish.
          </li>
          <li>
            <pre><code class="language-stscript">/magic-translate-text profile="My-Profile" Hello world</code></pre>
            translates "Hello world" using the "My-Profile" connection profile.
          </li>
          <li>
            <pre><code class="language-stscript">/magic-translate-text preset="My-Preset" Hello world</code></pre>
            translates "Hello world" using the "My-Preset" prompt preset.
          </li>
        </ul>
      </div>
    `,
    }),
  );
}

function registerCommand(command: any): void {
  const parser = context.SlashCommandParser as any;
  if (parser.commands?.[command.name]) {
    console.warn(`Magic Translation did not replace existing command /${command.name}`);
    return;
  }
  const callback = command.callback;
  const token = resources.generation;
  command.callback = (...args: any[]) => (resources.isCurrent(token) && isEnabled() ? callback(...args) : '');
  parser.addCommandObject(command);
  resources.add(() => {
    for (const name of [command.name, ...(command.aliases ?? [])]) {
      if (parser.commands?.[name] === command) delete parser.commands[name];
    }
  });
}

function importCheck(): boolean {
  if (!context.ConnectionManagerRequestService) {
    return false;
  }
  return true;
}

export function onDisable(): void {
  abortTranslations();
  resources.dispose();
  splitRuntime = undefined;
  initialized = false;
  $(document).off('.magicTranslation');
  $(
    '.magic-translation-settings, #magic_translate_wand_container, .mes_magic_translation_button, .magic_translation_preview',
  ).remove();
}

export const onDelete = onDisable;

export async function onEnable(): Promise<void> {
  const pending = initialization;
  if (pending) {
    await pending.catch(() => {});
    if (initialization && initialization !== pending) return onEnable();
  }
  if (initialized && resources.active) return;
  if (!importCheck()) {
    st_echo('error', `[${extensionName}] Make sure ST is updated.`);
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
  const work = (async () => {
    const result = await settingsManager.initializeSettings();
    if (!resources.isCurrent(token)) return;
    const settings = settingsManager.getSettings();
    // Handle migration from old format
    if (result.oldSettings && !result.oldSettings.promptPresets) {
      const oldTemplate = result.oldSettings.template;
      if (oldTemplate && oldTemplate !== DEFAULT_PROMPT) {
        settings.promptPresets.custom = {
          content: oldTemplate,
          filterCodeBlock: result.oldSettings.filterCodeBlock ?? true,
        };
        settings.promptPreset = 'custom';
        settingsManager.saveSettings();
      }
    }

    await main(token);
    if (resources.isCurrent(token)) initialized = true;
  })();
  initialization = work;
  try {
    await work;
  } catch (error) {
    if (resources.isCurrent(token)) {
      onDisable();
      st_echo('error', `Magic Translation initialization failed: ${error}`);
    }
  } finally {
    if (initialization === work) initialization = undefined;
  }
}

void onEnable();
