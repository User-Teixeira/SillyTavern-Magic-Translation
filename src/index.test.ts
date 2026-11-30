// Exercise the actual extension event handlers with a mocked ST host and no paid API calls.
let mockSettings: any;
let mockContext: any;
let mockRegex: any[];
let mockTextarea: any;
let mockInputClick: (() => Promise<void>) | undefined;
let mockModule: typeof import('./index.js');
const mockSend = jest.fn();
const mockEcho = jest.fn();
const mockUpdate = jest.fn();
const mockHandlers = new Map<string, Array<(...args: any[]) => any>>();

jest.mock('./config.js', () => ({
  get context() {
    return mockContext;
  },
  extensionName: 'SillyTavern-Magic-Translation',
  st_updateMessageBlock: (...args: any[]) => mockUpdate(...args),
}));
jest.mock('sillytavern-utils-lib/config', () => ({ st_echo: (...args: any[]) => mockEcho(...args), name1: 'User' }));
jest.mock('sillytavern-utils-lib', () => ({
  ExtensionSettingsManager: class {
    constructor(_key: string, defaults: any) {
      mockSettings = { ...structuredClone(defaults), ...mockSettings };
    }
    getSettings() {
      return mockSettings;
    }
    initializeSettings() {
      return Promise.resolve({});
    }
    saveSettings() {}
  },
  buildPresetSelect: () => {},
}));
jest.mock(
  '../../../regex/engine.js',
  () => ({
    regex_placement: { USER_INPUT: 1, AI_OUTPUT: 2 },
    getRegexScripts: () => mockRegex,
    getRegexedString: (text: string, placement: number) => {
      let value = text.replace(/<secret>[\s\S]*?<\/secret>/g, '');
      for (const script of mockRegex) {
        if (script.disabled || !script.promptOnly || !script.placement?.includes(placement) || !script.findRegex)
          continue;
        const find = /^\/(.*)\/([a-z]*)$/.exec(script.findRegex);
        value = value.replace(
          new RegExp(find ? find[1] : script.findRegex, find ? find[2] : 'g'),
          script.replaceString ?? '',
        );
      }
      return value;
    },
  }),
  { virtual: true },
);

const tick = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const first = 'FIRST'.repeat(24) + '\n';
const second = 'SECOND'.repeat(24) + '\n';

beforeEach(async () => {
  jest.resetModules();
  mockHandlers.clear();
  mockInputClick = undefined;
  mockSend.mockReset().mockResolvedValue({ content: '```\n번역\n```' });
  mockEcho.mockClear();
  mockUpdate.mockClear();
  mockRegex = [];
  mockSettings = { profile: 'profile-1', targetLanguage: 'ko', autoMode: 'responses' };
  const register = (event: string, handler: (...args: any[]) => any, prepend = false) => {
    const handlers = mockHandlers.get(event) ?? [];
    prepend ? handlers.unshift(handler) : handlers.push(handler);
    mockHandlers.set(event, handlers);
  };
  mockContext = {
    chat: [{ mes: first + second, name: 'Character', is_user: false, extra: {} }],
    characterId: 0,
    chatId: 'test-chat',
    extensionSettings: {
      connectionManager: { profiles: [{ id: 'profile-1', api: 'openai', preset: 'preset-1' }] },
      disabledExtensions: [],
    },
    ConnectionManagerRequestService: { sendRequest: mockSend, handleDropdown: () => {} },
    renderExtensionTemplateAsync: async () => '',
    substituteParams: (text: string) => text,
    saveChat: jest.fn(async () => {}),
    eventSource: {
      on: (event: string, handler: (...args: any[]) => any) => register(event, handler),
      makeFirst: (event: string, handler: (...args: any[]) => any) => register(event, handler, true),
      removeListener: (event: string, handler: (...args: any[]) => any) => {
        mockHandlers.set(
          event,
          (mockHandlers.get(event) ?? []).filter((value) => value !== handler),
        );
      },
      emit: async (event: string, ...args: any[]) => {
        for (const handler of mockHandlers.get(event) ?? []) await handler(...args);
      },
    },
    eventTypes: {
      GENERATION_STARTED: 'generation_started',
      STREAM_TOKEN_RECEIVED: 'stream_token_received',
      GENERATION_STOPPED: 'generation_stopped',
      CHAT_CHANGED: 'chat_id_changed',
      MESSAGE_DELETED: 'message_deleted',
      MESSAGE_SWIPED: 'message_swiped',
      MESSAGE_EDITED: 'message_edited',
    },
    SlashCommandParser: {
      commands: {},
      addCommandObject: (command: any) => {
        mockContext.SlashCommandParser.commands[command.name] = command;
      },
    },
    SlashCommand: { fromProps: (value: any) => value },
    SlashCommandArgument: { fromProps: (value: any) => value },
    SlashCommandNamedArgument: { fromProps: (value: any) => value },
    ARGUMENT_TYPE: { STRING: 'string', NUMBER: 'number' },
  };
  const chain: any = {};
  for (const method of [
    'find',
    'val',
    'prop',
    'on',
    'off',
    'remove',
    'empty',
    'text',
    'prepend',
    'append',
    'toggleClass',
    'attr',
    'trigger',
  ])
    chain[method] = () => chain;
  mockTextarea = { value: '', selectionStart: 0, selectionEnd: 0, dispatchEvent: jest.fn() };
  const menu = {
    appendChild: () => {},
    querySelector: () => ({
      addEventListener: (_type: string, handler: () => Promise<void>) => {
        mockInputClick = handler;
      },
    }),
  };
  Object.assign(globalThis, {
    SillyTavern: { getContext: () => mockContext },
    $: () => chain,
    document: {
      querySelector: (selector: string) =>
        selector === '#extensionsMenu' ? menu : selector === '#send_textarea' ? mockTextarea : null,
      createElement: () => ({ insertAdjacentHTML: () => {} }),
    },
  });
  mockModule = await import('./index.js');
  await mockModule.onEnable();
  await tick();
});

afterEach(async () => {
  await mockContext.eventSource.emit('chat_id_changed');
  mockModule.onDisable();
  await tick();
});

describe('extension integration', () => {
  it('leaves generated composer text untouched and never translates IMPERSONATE_READY', async () => {
    mockSettings.autoMode = 'both';
    mockTextarea.value = 'Generated persona reply';
    await mockContext.eventSource.emit('impersonate_ready', 'Generated persona reply');
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockTextarea.value).toBe('Generated persona reply');
    expect(mockTextarea.dispatchEvent).not.toHaveBeenCalled();
  });
  it('cancels split jobs on a main-stream error without requiring a final render event', async () => {
    Object.assign(mockSettings, { splitTranslation: true, splitChunkChars: 100 });
    mockSend.mockImplementation(() => new Promise(() => {}));
    const abortController = new AbortController();
    mockContext.streamingProcessor = { messageId: 0, type: 'normal', continueMessage: '', abortController };
    await mockContext.eventSource.emit('generation_started', 'normal', {}, false);
    await mockContext.eventSource.emit('stream_token_received', first);
    abortController.abort();
    await tick();
    expect(mockSend.mock.calls[0][3].signal.aborted).toBe(true);
    expect(mockContext.saveChat).not.toHaveBeenCalled();
  });

  it('does not abort the main generation when the extension is disabled', async () => {
    Object.assign(mockSettings, { splitTranslation: true, splitChunkChars: 100 });
    mockSend.mockImplementation(() => new Promise(() => {}));
    const abortController = new AbortController();
    mockContext.streamingProcessor = { messageId: 0, type: 'normal', continueMessage: '', abortController };
    await mockContext.eventSource.emit('generation_started', 'normal', {}, false);
    await mockContext.eventSource.emit('stream_token_received', first);
    mockModule.onDisable();
    expect(abortController.signal.aborted).toBe(false);
    expect(mockSend.mock.calls[0][3].signal.aborted).toBe(true);
  });
  it('serializes concurrent enable requests without duplicate subscriptions', async () => {
    const count = mockHandlers.get('stream_token_received')!.length;
    mockModule.onDisable();
    await Promise.all([mockModule.onEnable(), mockModule.onEnable(), mockModule.onEnable()]);
    expect(mockHandlers.get('stream_token_received')!.length).toBe(count);
  });

  it("does not replace another translator's result arriving during its request", async () => {
    let resolve!: (value: any) => void;
    mockSend.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = mockContext.eventSource.emit('character_message_rendered', 0);
    await tick();
    mockContext.chat[0].extra.display_text = 'another extension';
    resolve({ content: 'our late result' });
    await pending;
    expect(mockContext.chat[0].extra.display_text).toBe('another extension');
    expect(mockContext.saveChat).not.toHaveBeenCalled();
  });
  it('waits for final translation before later CHARACTER_MESSAGE_RENDERED listeners', async () => {
    Object.assign(mockSettings, { splitTranslation: true, splitChunkChars: 100 });
    const resolvers: Array<(value: any) => void> = [];
    mockSend.mockImplementation(
      () =>
        new Promise((done) => {
          resolvers.push(done);
        }),
    );
    const otherExtension = jest.fn();
    mockContext.eventSource.on('character_message_rendered', otherExtension);
    const pending = mockContext.eventSource.emit('character_message_rendered', 0);
    await tick();
    expect(otherExtension).not.toHaveBeenCalled();
    resolvers.forEach((resolve) => resolve({ content: 'translated' }));
    await pending;
    expect(mockContext.chat[0].extra.display_text).toBeDefined();
    expect(otherExtension).toHaveBeenCalledTimes(1);
  });

  it('aborts requests on disable and ignores their late replies', async () => {
    let resolve!: (value: any) => void;
    mockSend.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = mockContext.eventSource.emit('character_message_rendered', 0);
    await tick();
    mockModule.onDisable();
    expect(mockSend.mock.calls[0][3].signal.aborted).toBe(true);
    resolve({ content: 'late result' });
    await pending;
    expect(mockContext.saveChat).not.toHaveBeenCalled();
  });
  it('is idempotent and unregisters only owned listeners and commands on disable', async () => {
    const other = jest.fn();
    mockContext.eventSource.on('stream_token_received', other);
    const count = mockHandlers.get('stream_token_received')!.length;
    await mockModule.onEnable();
    expect(mockHandlers.get('stream_token_received')!.length).toBe(count);
    mockModule.onDisable();
    expect(mockHandlers.get('stream_token_received')).toEqual([other]);
    expect(mockContext.SlashCommandParser.commands['magic-translate']).toBeUndefined();
    await mockModule.onEnable();
    expect(mockHandlers.get('stream_token_received')!.length).toBe(count);
  });

  it("keeps another extension's replacement command during cleanup", () => {
    const replacement = { name: 'magic-translate', callback: () => 'other' };
    mockContext.SlashCommandParser.commands['magic-translate'] = replacement;
    mockModule.onDisable();
    expect(mockContext.SlashCommandParser.commands['magic-translate']).toBe(replacement);
  });

  it('does not register a composer translation button or composer-only settings', () => {
    expect(mockInputClick).toBeUndefined();
    expect(mockSettings.inputPrompt).toBeUndefined();
    expect(mockSettings.inputFilterCodeBlock).toBeUndefined();
  });

  it('does not save legacy translation into a switched chat', async () => {
    let resolve!: (value: any) => void;
    mockSend.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = mockContext.eventSource.emit('character_message_rendered', 0);
    await tick();
    mockContext.chatId = 'other-chat';
    await mockContext.eventSource.emit('chat_id_changed');
    resolve({ content: 'late result' });
    await pending;
    expect(mockContext.saveChat).not.toHaveBeenCalled();
  });
  it('defaults OFF and still makes exactly the legacy whole-message request', async () => {
    expect(mockSettings.splitTranslation).toBe(false);
    mockContext.streamingProcessor = { messageId: 0, type: 'normal', continueMessage: '' };
    await mockContext.eventSource.emit('generation_started', 'normal', {}, false);
    await mockContext.eventSource.emit('stream_token_received', first + second);
    expect(mockSend).not.toHaveBeenCalled();
    await mockContext.eventSource.emit('character_message_rendered', 0);
    expect(mockSend).toHaveBeenCalledTimes(1);
    const [profile, messages, maxTokens, custom] = mockSend.mock.calls[0];
    expect(profile).toBe('profile-1');
    expect(messages[0].content).toContain(first + second);
    expect(maxTokens).toBeUndefined();
    expect(custom.includePreset).toBe(true);
    expect(custom.signal).toBeInstanceOf(AbortSignal);
    expect(mockContext.chat[0].extra.display_text).toBe('번역');
    expect(mockContext.chat[0].mes).toBe(first + second);
  });

  it('sends only the current part in source placeholders and completes once', async () => {
    Object.assign(mockSettings, { splitTranslation: true, splitChunkChars: 100, splitContextChars: 0 });
    mockSettings.promptPresets.default.content = '{{prompt}}|{{message.mes}}|{{chat_1}}';
    mockContext.streamingProcessor = { messageId: 0, type: 'normal', continueMessage: '' };
    await mockContext.eventSource.emit('generation_started', 'normal', {}, false);
    await mockContext.eventSource.emit('stream_token_received', first + second);
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[0][1][0].content).toBe(`${first}|${first}|${first}`);
    expect(mockSend.mock.calls[1][1][0].content).toBe(`${second}|${second}|${second}`);
    await mockContext.eventSource.emit('character_message_rendered', 0);
    await tick();
    await mockContext.eventSource.emit('character_message_rendered', 0);
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockContext.chat[0].extra.display_text).toBe('번역\n번역\n');
    expect(mockContext.saveChat).toHaveBeenCalledTimes(1);
  });

  it('returns from a stream handler while translation requests are still pending and cancels on stop', async () => {
    Object.assign(mockSettings, { splitTranslation: true, splitChunkChars: 100 });
    mockSend.mockImplementation(() => new Promise(() => {}));
    mockContext.streamingProcessor = { messageId: 0, type: 'normal', continueMessage: '' };
    await mockContext.eventSource.emit('generation_started', 'normal', {}, false);
    await mockContext.eventSource.emit('stream_token_received', first + second);
    expect(mockSend).toHaveBeenCalledTimes(2);
    await mockContext.eventSource.emit('generation_stopped');
    expect(mockSend.mock.calls.every((call) => call[3].signal.aborted)).toBe(true);
    await mockContext.eventSource.emit('character_message_rendered', 0);
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockContext.saveChat).not.toHaveBeenCalled();
  });

  it('translates ordinary text while an excluded block is still streaming and preserves that block', async () => {
    Object.assign(mockSettings, { splitTranslation: true, splitChunkChars: 100 });
    mockRegex = [
      { promptOnly: true, placement: [2], findRegex: '/<secret>[\\s\\S]*?<\\/secret>/g', replaceString: '' },
    ];
    mockContext.streamingProcessor = { messageId: 0, type: 'normal', continueMessage: '' };
    await mockContext.eventSource.emit('generation_started', 'normal', {}, false);
    await mockContext.eventSource.emit('stream_token_received', first + '<secret>PRIVATE');
    expect(mockSend).toHaveBeenCalledTimes(1);
    mockContext.chat[0].mes = first + '<secret>PRIVATE\nSTILL PRIVATE</secret>' + second;
    await mockContext.eventSource.emit('character_message_rendered', 0);
    await tick();
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(mockSend.mock.calls)).not.toContain('PRIVATE');
    expect(mockContext.chat[0].extra.display_text).toBe('번역\n<secret>PRIVATE\nSTILL PRIVATE</secret>번역\n');
  });

  it('applies prompt replacements per live segment without re-requesting completed parts at EOF', async () => {
    Object.assign(mockSettings, { splitTranslation: true, splitChunkChars: 100, splitContextChars: 0 });
    mockSettings.promptPresets.default.content = '{{prompt}}|{{message.mes}}|{{chat_1}}';
    mockRegex = [{ promptOnly: true, placement: [2], findRegex: '/FIRST/g', replaceString: 'RENAMED' }];
    mockContext.streamingProcessor = { messageId: 0, type: 'normal', continueMessage: '' };
    await mockContext.eventSource.emit('generation_started', 'normal', {}, false);
    await mockContext.eventSource.emit('stream_token_received', first);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][1][0].content).toBe(Array(3).fill(first.replace(/FIRST/g, 'RENAMED')).join('|'));
    await tick();
    expect(mockContext.saveChat).not.toHaveBeenCalled();
    await mockContext.eventSource.emit('stream_token_received', first + second);
    await mockContext.eventSource.emit('character_message_rendered', 0);
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockContext.chat[0].mes).toBe(first + second);
    expect(mockContext.chat[0].extra.display_text).toBe('번역\n번역\n');
  });

  it('starts streaming even on an older host without regex script inspection', async () => {
    Object.assign(mockSettings, { splitTranslation: true, splitChunkChars: 100 });
    jest.requireMock('../../../regex/engine.js').getRegexScripts = undefined;
    mockContext.streamingProcessor = { messageId: 0, type: 'normal', continueMessage: '' };
    await mockContext.eventSource.emit('generation_started', 'normal', {}, false);
    await mockContext.eventSource.emit('stream_token_received', first);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('keeps automatic sent-user-message translation as a single request when splitting is enabled', async () => {
    Object.assign(mockSettings, { splitTranslation: true, autoMode: 'both' });
    mockContext.chat[0] = { mes: '안녕', name: 'User', is_user: true, extra: {} };
    mockSend.mockResolvedValue({ content: '```\nHello\n```' });
    await mockContext.eventSource.emit('user_message_rendered', 0);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][1][0].content).toContain('into English');
    expect(mockSend.mock.calls[0][1][0].content).toContain('안녕');
    expect(mockContext.chat[0].mes).toBe('Hello');
  });

  it('uses bounded recent history for the first part, then only preceding current source', async () => {
    Object.assign(mockSettings, { splitTranslation: true, splitChunkChars: 100, splitContextChars: 30 });
    mockSettings.promptPresets.default.content =
      'REF={{previous_source}}\nHISTORY={{#each chat}}{{this.mes}}{{/each}}\nTEXT={{prompt}}';
    mockContext.chat.unshift(
      { mes: 'UNRELATED_OLDER_HISTORY', name: 'Other' },
      { mes: 'AI_HEAD_' + 'A'.repeat(100) + 'AI_TAIL', name: 'Character', is_user: false },
      { mes: 'USER_END', name: 'User', is_user: true },
    );
    await mockContext.eventSource.emit('character_message_rendered', 3);
    expect(mockSend).toHaveBeenCalledTimes(2);
    const firstPrompt = mockSend.mock.calls[0][1][0].content;
    const secondPrompt = mockSend.mock.calls[1][1][0].content;
    expect(firstPrompt).toContain('[Assistant: Character]');
    expect(firstPrompt).toContain('[User: User]');
    expect(firstPrompt).toContain('AI_TAIL');
    expect(firstPrompt).toContain('USER_END');
    expect(firstPrompt).not.toContain('AI_HEAD');
    expect(JSON.stringify(mockSend.mock.calls)).not.toContain('UNRELATED_OLDER_HISTORY');
    expect(secondPrompt).toContain('REF=' + first.slice(-30));
    expect(secondPrompt).not.toContain('USER_END');
    expect(secondPrompt).not.toContain('AI_TAIL');
    expect(mockContext.chat[3].mes).toBe(first + second);
    expect(mockContext.chat[3].extra.display_text).toBe('번역\n번역\n');
  });

  it.each([false, true])('omits all context when disabled or zero-length (enabled=%s)', async (enabled) => {
    Object.assign(mockSettings, {
      splitTranslation: true,
      splitChunkChars: 100,
      splitUseContext: enabled,
      splitContextChars: enabled ? 0 : 1000,
    });
    mockSettings.promptPresets.default.content =
      '{{previous_source}}|{{#each chat}}{{this.mes}}{{/each}}|{{chat_2}}|{{prompt}}';
    mockContext.chat.unshift({ mes: 'DO_NOT_SEND_HISTORY', name: 'User', is_user: true });
    await mockContext.eventSource.emit('character_message_rendered', 1);
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[0][1][0].content).toBe('|||' + first);
    expect(mockSend.mock.calls[1][1][0].content).toBe('|||' + second);
  });

  it('filters previous messages before using their tails as first-part context', async () => {
    Object.assign(mockSettings, { splitTranslation: true, splitChunkChars: 100, splitContextChars: 1000 });
    mockContext.chat.unshift(
      { mes: '<secret>PRIVATE_HISTORY</secret>VISIBLE_AI', name: 'Character' },
      { mes: '<secret>PRIVATE_USER</secret>VISIBLE_USER', name: 'User', is_user: true },
    );
    await mockContext.eventSource.emit('character_message_rendered', 2);
    const sent = JSON.stringify(mockSend.mock.calls);
    expect(sent).not.toContain('PRIVATE');
    expect(sent).toContain('VISIBLE_AI');
    expect(sent).toContain('VISIBLE_USER');
  });
});
