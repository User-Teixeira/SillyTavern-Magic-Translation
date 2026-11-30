import { renderPromptTemplate } from './prompt.js';
it('replaces only the two supported slots without interpreting inserted source', () => {
  expect(renderPromptTemplate('{{ prompt }}|{{previous_source}}', '{{previous_source}} $&', 'prior')).toBe(
    '{{previous_source}} $&|prior',
  );
});
it('adds reference context for a custom prompt without a reference slot', () => {
  expect(renderPromptTemplate('Translate {{prompt}}', 'source', 'prior')).toContain('prior\n\nTranslate source');
});
it('does not execute advanced or native ST macros', () => {
  expect(renderPromptTemplate('{{#each chat}}{{char}}{{/each}} {{prompt}}', 'source', '')).toBe(
    '{{#each chat}}{{char}}{{/each}} source',
  );
});
