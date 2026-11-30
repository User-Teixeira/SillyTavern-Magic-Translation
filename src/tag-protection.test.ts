import { firstProtectedSpan, referenceText } from './tag-protection.js';
import { DEFAULT_SPLIT_OPTIONS, SplitTranslation } from './split-translation.js';
const options = { ...DEFAULT_SPLIT_OPTIONS, chunkChars: 5 };
it('finds a complete nested block, including quoted attribute delimiters', () => {
  const tag = '<status title="a > b"><item>raw</item><br/></status>';
  expect(firstProtectedSpan('A' + tag + 'B')).toEqual({ start: 1, end: tag.length + 1 });
});
it('holds an open tag block but immediately translates preceding ordinary text', async () => {
  const translate = jest.fn(async (text: string) => text.replace('raw', '번역된 상태'));
  const queue = new SplitTranslation(options, { translate, progress: () => {} });
  queue.update('Before!\n<status>raw');
  expect(translate).toHaveBeenCalledTimes(1);
  queue.update('Before!\n<status>raw</status>After!', true);
  expect(await queue.completion).toBe('Before!\n<status>번역된 상태</status>After!');
  expect(translate.mock.calls.map((call) => call[0])).toEqual(['Before!\n', '<status>raw</status>', 'After!']);
});
it.each(['<status>raw', '<status title="unfinished', '<!-- unfinished'])(
  'sends incomplete %s once at EOF',
  async (tag) => {
    const translate = jest.fn(async (text: string) => text);
    const queue = new SplitTranslation(options, { translate, progress: () => {} });
    queue.update(tag);
    expect(translate).not.toHaveBeenCalled();
    queue.update(tag, true);
    expect(await queue.completion).toBe(tag);
    expect(translate).toHaveBeenCalledTimes(1);
    expect(translate.mock.calls[0][0]).toBe(tag);
  },
);
it('does not treat arithmetic comparisons as tags', () => {
  expect(firstProtectedSpan('a < 3 and b > 2')).toBeUndefined();
});
it('removes only tag blocks from reference context', () => {
  expect(referenceText('A <status>raw</status> B `code` {{macro}}')).toBe('A  B `code` {{macro}}');
});
it.each([
  '<status title="a > b"><item>raw\nraw</item><br/></status>',
  '<status>' + 'raw'.repeat(100) + '</status>',
  '<status>first</status><status>second</status>',
  '<br/>',
  '<!-- hidden -->',
])('sends tagged source intact but excludes it from later references: %s', async (tag) => {
  const translate = jest.fn(async (text: string, _previous: string) => text);
  const queue = new SplitTranslation({ ...options, contextChars: 4 }, { translate, progress: () => {} });
  const source = 'Before!\n' + tag + 'After!';
  queue.update(source, true);
  expect(await queue.completion).toBe(source);
  expect(translate.mock.calls.map((call) => call[0]).join('')).toBe(source);
  expect(translate.mock.calls.at(-1)).toEqual(['After!', 're!\n', queue.controller.signal]);
  expect(translate.mock.calls.slice(1).every((call) => call[1] === 're!\n')).toBe(true);
});
it('translates a fully wrapped response without waiting for any plain source', async () => {
  const translate = jest.fn(async (text: string, _previous: string) => text.replace('raw', '번역'));
  const queue = new SplitTranslation(options, { translate, progress: () => {} });
  queue.update('<status>raw</status>');
  expect(translate).toHaveBeenCalledTimes(1);
  queue.update('<status>raw</status>', true);
  expect(await queue.completion).toBe('<status>번역</status>');
  expect(translate).toHaveBeenCalledTimes(1);
});
it('does not add protection rules for code or macros', async () => {
  const translate = jest.fn(async (text: string) => text.toUpperCase());
  const queue = new SplitTranslation(options, { translate, progress: () => {} });
  queue.update('`code` {{macro}}', true);
  expect(await queue.completion).toBe('`CODE` {{MACRO}}');
  expect(translate).toHaveBeenCalledTimes(1);
});
