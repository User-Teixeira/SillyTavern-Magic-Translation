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
      'MESSAGE_UPDATED',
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
it('does not load or apply regex scripts and sends complete tag blocks for translation', async () => {
  mockContext.extensionSettings.regex = [{ promptOnly: true, findRegex: '/FIRST/g', replaceString: 'CHANGED' }];
  Object.assign(mockContext.extensionSettings.magicTranslation, {
    prompt: 'CURRENT={{prompt}}\nREFERENCE={{previous_source}}',
    splitContextChars: 1000,
  });
  mockSend.mockImplementation(async (_profile, messages) => ({
    content: messages[0].content.startsWith('CURRENT=<status>')
      ? '```\n<status>번역된 상태</status>번역\n```'
      : '```\n번역\n```',
  }));
  await emit('generation_started', 'normal', {}, false);
  await stream(first + '<status>raw');
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend.mock.calls[0][1][0].content).toBe('CURRENT=' + first + '\nREFERENCE=');
  const source = first + '<status>raw</status>' + second;
  mockContext.chat[0].mes = source;
  await stream(source);
  await emit('character_message_rendered', 0);
  expect(mockContext.chat[0].extra.display_text).toBe('번역\n<status>번역된 상태</status>번역\n');
  expect(mockSend).toHaveBeenCalledTimes(2);
  const prompts = mockSend.mock.calls.map((call) => call[1][0].content);
  expect(prompts[1].split('\nREFERENCE=')[0]).toBe('CURRENT=<status>raw</status>' + second);
  expect(prompts.every((prompt) => !prompt.split('\nREFERENCE=')[1].includes('<status>'))).toBe(true);
  expect(JSON.stringify(prompts)).not.toContain('CHANGED');
});
it('excludes tag contents from history before truncation and from references after a mixed tag/prose part', async () => {
  Object.assign(mockContext.extensionSettings.magicTranslation, {
    prompt: 'CURRENT={{prompt}}\nREFERENCE={{previous_source}}',
    splitContextChars: 24,
  });
  mockContext.chat.unshift(
    { mes: '<status>HIDDEN_HISTORY</status>Older', name: 'NPC' },
    { mes: 'Recent<status>' + 'HIDDEN_HISTORY'.repeat(30) + '</status>', name: 'User', is_user: true },
  );
  const tagged = '<status>' + 'HIDDEN_CURRENT'.repeat(30) + '</status>';
  mockContext.chat[2].mes = tagged + second + 'TAIL';
  await emit('character_message_rendered', 2);
  const prompts = mockSend.mock.calls.map((call) => call[1][0].content);
  expect(prompts).toHaveLength(2);
  expect(prompts[0].split('\nREFERENCE=')[0]).toBe('CURRENT=' + tagged + second);
  expect(prompts[0].split('\nREFERENCE=')[1]).toContain('Older');
  expect(prompts[0].split('\nREFERENCE=')[1]).toContain('Recent');
  expect(prompts.every((prompt) => !prompt.split('\nREFERENCE=')[1].includes('HIDDEN'))).toBe(true);
  expect(prompts[1]).toBe('CURRENT=TAIL\nREFERENCE=' + second.slice(-24));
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
it.each([false, true])(
  'keeps an edited message translation visible without translating or saving again (is_user=%s)',
  async (is_user) => {
    mockContext.chat[0].is_user = is_user;
    mockContext.extensionSettings.magicTranslation.autoMode = 'both';
    await emit('character_message_rendered', 0);
    const message = mockContext.chat[0];
    const translation = message.extra.display_text;
    mockSend.mockClear();
    mockContext.saveChat.mockClear();
    message.mes = 'Edited source';
    await emit('message_edited', 0);
    // Match ST's edit completion: render source, then emit MESSAGE_UPDATED.
    const body = document.querySelector('.mes_text')!;
    body.textContent = message.mes;
    await emit('message_updated', 0);
    expect(body.textContent).toBe(translation);
    expect(message.mes).toBe('Edited source');
    expect(message.extra.display_text).toBe(translation);
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockContext.saveChat).not.toHaveBeenCalled();

    $('#chat .mes').append('<div class="mes_magic_translation_button"></div>');
    $('.mes_magic_translation_button').trigger('click');
    await tick();
    expect(body.textContent).toBe('Edited source');
    expect(message.extra.display_text).toBeUndefined();
    await emit('message_updated', 0);
    expect(body.textContent).toBe('Edited source');
  },
);
it.each([false, true])(
  'keeps a saved translation visible after reload with automatic translation off (is_user=%s)',
  async (is_user) => {
    mockContext.chat[0].is_user = is_user;
    mockContext.extensionSettings.magicTranslation.autoMode = 'none';
    mockContext.chat[0].extra = { display_text: 'Saved translation', magic_translation: true };
    mockContext.chat[0].mes = 'Edited source';
    await emit('message_updated', 0);
    expect(document.querySelector('.mes_text')!.textContent).toBe('Saved translation');
    expect(mockSend).not.toHaveBeenCalled();
  },
);
it('leaves an open editor intact and restores the translation when editing finishes', async () => {
  mockContext.chat[0].extra = { display_text: 'Saved translation', magic_translation: true };
  const body = document.querySelector('.mes_text')!;
  body.innerHTML = '<textarea class="edit_textarea">Draft edit</textarea>';
  await emit('message_updated', 0);
  expect(body.querySelector('textarea')!.value).toBe('Draft edit');
  body.textContent = 'Edited source';
  await emit('message_updated', 0);
  expect(body.textContent).toBe('Saved translation');
});
it.each([false, true])('does not restore foreign display text on updates (is_user=%s)', async (is_user) => {
  const message = mockContext.chat[0];
  message.is_user = is_user;
  const body = document.querySelector('.mes_text')!;
  body.textContent = 'Host render';
  message.extra = { display_text: 'Foreign translation' };
  await emit('message_updated', 0);
  expect(body.textContent).toBe('Host render');
  expect(mockSend).not.toHaveBeenCalled();
});
it.each(['inputs', 'both'])(
  'preserves sent-user source while displaying automatic translation in %s mode',
  async (mode) => {
    mockContext.extensionSettings.magicTranslation.autoMode = mode;
    mockContext.chat[0] = { mes: '안녕', name: 'User', is_user: true, extra: {} };
    mockSend.mockResolvedValue({ content: '```\nHello\n```' });
    await emit('impersonate_ready', 'draft');
    expect(mockSend).not.toHaveBeenCalled();
    await emit('user_message_rendered', 0);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockContext.chat[0].mes).toBe('안녕');
    expect(mockContext.chat[0].extra.display_text).toBe('Hello');
    expect(document.querySelector('.mes_text')!.textContent).toBe('Hello');
    const saved = JSON.parse(JSON.stringify(mockContext.chat[0]));
    expect(saved.mes).toBe('안녕');
    expect(saved.extra.display_text).toBe('Hello');
  },
);
it('manually translates a user message and toggles back to its original without another API request', async () => {
  mockContext.extensionSettings.magicTranslation.autoMode = 'none';
  mockContext.chat[0] = { mes: '안녕', name: 'User', is_user: true, extra: { other: 'keep' } };
  mockSend.mockResolvedValue({ content: '```\nHello\n```' });
  $('#chat .mes').append('<div class="mes_magic_translation_button"></div>');
  $('.mes_magic_translation_button').trigger('click');
  await tick();
  expect(mockContext.chat[0].mes).toBe('안녕');
  expect(mockContext.chat[0].extra).toEqual({ other: 'keep', display_text: 'Hello', magic_translation: true });
  expect(document.querySelector('.mes_text')!.textContent).toBe('Hello');
  $('.mes_magic_translation_button').trigger('click');
  await tick();
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockContext.chat[0].mes).toBe('안녕');
  expect(mockContext.chat[0].extra).toEqual({ other: 'keep' });
  expect(document.querySelector('.mes_text')!.textContent).toBe('안녕');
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

const paintFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
it('collapses the body, streams cumulative text in order and saves only the completed translation', async () => {
  expect($('.stream_translation').prop('checked')).toBe(false);
  $('.stream_translation').prop('checked', true).trigger('change');
  expect(mockContext.extensionSettings.magicTranslation.streamTranslation).toBe(true);
  $('.mes_text').text(first + second);
  let start!: () => void;
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => (start = resolve));
  const end = new Promise<void>((resolve) => (finish = resolve));
  mockSend
    .mockResolvedValueOnce(async function* () {
      await ready;
      yield { text: '```md\n하' };
      yield { text: '```md\n하나' };
      await end;
      yield { text: '```md\n하나!\n```' };
    })
    .mockResolvedValueOnce({ content: '둘' });
  const job = emit('character_message_rendered', 0);
  await tick();
  await paintFrame();
  expect(mockSend.mock.calls[0][3].stream).toBe(true);
  expect($('.mes_text').text()).toBe('');
  start();
  await tick();
  await paintFrame();
  expect($('.mes_text').text()).toBe('하나');
  expect(mockContext.chat[0].extra.display_text).toBeUndefined();
  expect(mockContext.saveChat).not.toHaveBeenCalled();
  finish();
  await job;
  expect($('.mes_text').text()).toBe('하나!\n둘\n');
  expect(mockContext.chat[0].mes).toBe(first + second);
  expect(mockContext.saveChat).toHaveBeenCalledTimes(1);
});
it('restores the original when manual streaming stops and ignores late tokens', async () => {
  $('.stream_translation').prop('checked', true).trigger('change');
  mockContext.chat[0].mes = 'Original';
  $('.mes_text').text('Original');
  let finish!: () => void;
  const end = new Promise<void>((resolve) => (finish = resolve));
  mockSend.mockResolvedValue(async function* () {
    yield { text: '미완' };
    await end;
    yield { text: '미완성' };
  });
  $('#chat .mes').append('<div class="mes_magic_translation_button"></div>');
  $('.mes_magic_translation_button').trigger('click');
  await tick();
  await paintFrame();
  expect($('.mes_text').text()).toBe('미완');
  $('.mes_magic_translation_button').trigger('click');
  finish();
  await tick();
  await paintFrame();
  expect($('.mes_text').text()).toBe('Original');
  expect(mockContext.saveChat).not.toHaveBeenCalled();
});
it('retries once without streaming when the provider rejects stream mode', async () => {
  $('.stream_translation').prop('checked', true).trigger('change');
  mockContext.chat[0].mes = 'Original';
  mockSend.mockRejectedValueOnce(new Error('Streaming not supported'));
  await emit('character_message_rendered', 0);
  expect(mockSend).toHaveBeenCalledTimes(2);
  expect(mockSend.mock.calls[1][3].stream).toBeUndefined();
  expect($('.mes_text').text()).toBe('번역');
});
