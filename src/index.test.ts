/** @jest-environment jsdom */
import $ from 'jquery';
import { readFileSync } from 'node:fs';
let mockContext: any;
let mockModule: typeof import('./index.js');
const mockSend = jest.fn();
const handlers = new Map<string, Array<(...args: any[]) => any>>();
const template = readFileSync('templates/settings.html', 'utf8');
jest.mock('./config.js', () => ({
  get context() {
    return mockContext;
  },
  extensionName: 'SillyTavern-Magic-Translation',
  st_updateMessageBlock: (id: number, message: any) => {
    const body = document.querySelector(`#chat .mes[mesid="${id}"] .mes_text`);
    if (body) body.textContent = message.extra?.display_text ?? message.mes;
  },
}));
const tick = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const first = 'FIRST'.repeat(24) + '\n';
const second = 'SECOND'.repeat(24) + '\n';
beforeEach(async () => {
  jest.resetModules();
  handlers.clear();
  mockSend.mockReset().mockResolvedValue({ content: '```\n번역\n```' });
  document.body.innerHTML =
    '<div id="extensions_settings"></div><div id="message_template"><div class="mes_buttons"><div class="extraMesButtons"></div></div></div><div id="chat"><div class="mes" mesid="0"><div class="mes_text"></div></div></div>';
  const events = Object.fromEntries(
    [
      'GENERATION_STARTED',
      'STREAM_TOKEN_RECEIVED',
      'GENERATION_STOPPED',
      'CHARACTER_MESSAGE_RENDERED',
      'USER_MESSAGE_RENDERED',
      'CHAT_CHANGED',
      'MESSAGE_DELETED',
      'MESSAGE_SWIPED',
      'MESSAGE_EDITED',
    ].map((name) => [name, name.toLowerCase()]),
  );
  mockContext = {
    chat: [{ mes: first + second, name: 'Character', is_user: false, extra: {} }],
    chatId: 'test-chat',
    characterId: 0,
    extensionSettings: {
      magicTranslation: { profile: 'p', autoMode: 'responses', splitChunkChars: 100, splitContextChars: 0 },
      connectionManager: { profiles: [{ id: 'p', name: 'Profile', api: 'openai', preset: 'Default' }] },
    },
    ConnectionManagerRequestService: { sendRequest: mockSend },
    renderExtensionTemplateAsync: jest.fn(async () => template),
    saveSettingsDebounced: jest.fn(),
    saveChat: jest.fn(async () => {}),
    messageFormatting: (text: string) => text,
    Popup: { show: { confirm: async () => true } },
    eventTypes: events,
    eventSource: {
      on: (event: string, handler: (...args: any[]) => any) =>
        handlers.set(event, [...(handlers.get(event) ?? []), handler]),
      makeFirst: (event: string, handler: (...args: any[]) => any) =>
        handlers.set(event, [handler, ...(handlers.get(event) ?? [])]),
      removeListener: (event: string, handler: any) =>
        handlers.set(
          event,
          (handlers.get(event) ?? []).filter((fn) => fn !== handler),
        ),
      emit: async (event: string, ...args: any[]) => {
        for (const handler of handlers.get(event) ?? []) await handler(...args);
      },
    },
    SlashCommandParser: { commands: {} },
  };
  (globalThis as any).SillyTavern = { getContext: () => mockContext };
  (globalThis as any).$ = $;
  (globalThis as any).toastr = { error: jest.fn() };
  mockModule = await import('./index.js');
  await mockModule.onEnable();
  await tick();
});
afterEach(() => {
  mockModule.onDisable();
});
const emit = (event: string, ...args: any[]) => mockContext.eventSource.emit(event, ...args);
const stream = async (text: string) => {
  mockContext.streamingProcessor = { messageId: 0, type: 'normal', continueMessage: '' };
  await emit('stream_token_received', text);
};
it('uses one engine, one prompt and two slots with no slash/preset/language controls', async () => {
  expect(document.querySelector('.prompt_preset,.target_language,.split_translation')).toBeNull();
  expect(mockContext.SlashCommandParser.commands).toEqual({});
  const settings = mockContext.extensionSettings.magicTranslation;
  settings.prompt = '{{prompt}}|{{previous_source}}';
  await emit('generation_started', 'normal', {}, false);
  await stream(first + second);
  expect(mockSend).toHaveBeenCalledTimes(2);
  expect(mockSend.mock.calls[0][1][0].content).toBe(first + '|');
  await emit('character_message_rendered', 0);
  expect(mockSend).toHaveBeenCalledTimes(2);
  expect(mockContext.chat[0].extra.display_text).toBe('번역\n번역\n');
});
it('does not load or apply regex scripts and keeps complete tag blocks unchanged', async () => {
  mockContext.extensionSettings.regex = [{ promptOnly: true, findRegex: '/FIRST/g', replaceString: 'CHANGED' }];
  mockContext.extensionSettings.magicTranslation.prompt = '{{prompt}}';
  await emit('generation_started', 'normal', {}, false);
  await stream(first + '<status>raw');
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend.mock.calls[0][1][0].content).toBe(first);
  const source = first + '<status>raw</status>' + second;
  mockContext.chat[0].mes = source;
  await stream(source);
  await emit('character_message_rendered', 0);
  expect(mockContext.chat[0].extra.display_text).toBe('번역\n<status>raw</status>번역\n');
  expect(JSON.stringify(mockSend.mock.calls)).not.toContain('<status>');
});
it('does not restart or cancel when stored source is edited before completion', async () => {
  await emit('generation_started', 'normal', {}, false);
  await stream(first + second);
  const signals = mockSend.mock.calls.map((call) => call[3].signal);
  mockContext.chat[0].mes = 'Edited by another extension';
  await emit('message_edited', 0);
  await emit('character_message_rendered', 0);
  expect(mockSend).toHaveBeenCalledTimes(2);
  expect(signals.every((signal) => !signal.aborted)).toBe(true);
  expect(mockContext.chat[0].extra.display_text).toBe('번역\n번역\n');
  expect(mockContext.chat[0].mes).toBe('Edited by another extension');
});
it('keeps sent-user-message translation and leaves input-box generation alone', async () => {
  mockContext.extensionSettings.magicTranslation.autoMode = 'both';
  mockContext.chat[0] = { mes: '안녕', name: 'User', is_user: true, extra: {} };
  mockSend.mockResolvedValue({ content: '```\nHello\n```' });
  await emit('impersonate_ready', 'draft');
  expect(mockSend).not.toHaveBeenCalled();
  await emit('user_message_rendered', 0);
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockContext.chat[0].mes).toBe('Hello');
});
it('aborts only owned requests on disable and leaves other event listeners', async () => {
  mockSend.mockImplementation(() => new Promise(() => {}));
  const other = jest.fn();
  mockContext.eventSource.on('stream_token_received', other);
  const pending = emit('character_message_rendered', 0);
  await tick();
  const signal = mockSend.mock.calls[0][3].signal;
  mockModule.onDisable();
  expect(signal.aborted).toBe(true);
  expect(handlers.get('stream_token_received')).toEqual([other]);
  expect(document.querySelector('.magic-translation-settings')).toBeNull();
  await pending;
});
it('does not retry a failed live request when the final render arrives', async () => {
  mockSend.mockRejectedValue(new Error('mock failure'));
  await emit('generation_started', 'normal', {}, false);
  await stream(first);
  await tick();
  await emit('character_message_rendered', 0);
  expect(mockSend).toHaveBeenCalledTimes(1);
});
it('uses the last two messages for first-part context and supports turning references off', async () => {
  const settings = mockContext.extensionSettings.magicTranslation;
  Object.assign(settings, { prompt: 'REF={{previous_source}}\nTEXT={{prompt}}', splitContextChars: 1000 });
  mockContext.chat.unshift({ mes: 'Older AI', name: 'NPC' }, { mes: 'Recent user', name: 'User', is_user: true });
  await emit('character_message_rendered', 2);
  expect(mockSend.mock.calls[0][1][0].content).toContain('Older AI');
  expect(mockSend.mock.calls[0][1][0].content).toContain('Recent user');
  expect(mockSend.mock.calls[1][1][0].content).not.toContain('Recent user');
  mockSend.mockClear();
  settings.splitUseContext = false;
  $('.split_use_context').prop('checked', false).trigger('change');
  await mockModule.onEnable();
  mockContext.chat.push({ mes: 'New request', name: 'NPC', extra: {} });
  await emit('character_message_rendered', 3);
  expect(mockSend.mock.calls[0][1][0].content).toBe('REF=\nTEXT=New request');
});
