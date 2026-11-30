import { readSettings } from './settings.js';
it('keeps the selected legacy preset as the single prompt and resolves language once', () => {
  const settings = readSettings({
    profile: 'p',
    targetLanguage: 'ko',
    promptPreset: 'custom',
    promptPresets: {
      custom: { content: 'Into {{language}}: {{message.mes}} / {{previous_source}}', filterCodeBlock: false },
    },
    splitChunkChars: 500,
    splitUseContext: false,
    autoMode: 'both',
  });
  expect(settings.prompt).toBe('Into Korean: {{prompt}} / {{previous_source}}');
  expect(settings.profile).toBe('p');
  expect(settings.filterCodeBlock).toBe(false);
  expect(settings.splitChunkChars).toBe(500);
  expect(settings.autoMode).toBe('both');
  expect(settings.splitUseContext).toBe(false);
  expect(settings).not.toHaveProperty('targetLanguage');
  expect(settings).not.toHaveProperty('promptPresets');
  expect(settings).not.toHaveProperty('splitTranslation');
});
it('preserves a custom single prompt across reloads', () => {
  const once = readSettings({ prompt: 'Custom {{prompt}}', filterCodeBlock: false });
  expect(readSettings(once)).toEqual(once);
});
it('leaves retired macro names literal in an already migrated prompt', () => {
  const prompt = '{{language}} {{chat_1}} {{message.mes}} {{prompt}}';
  expect(readSettings(readSettings({ prompt })).prompt).toBe(prompt);
});
