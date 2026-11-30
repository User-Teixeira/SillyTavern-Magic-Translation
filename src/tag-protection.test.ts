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
  expect(translate.mock.calls.map((call) => call[0])).toEqual(['Before!\n', '<status>raw</status>After!']);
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
  const source = 'Before!\n' + tag + 'After!\nTail';
  queue.update(source, true);
  expect(await queue.completion).toBe(source);
  expect(translate.mock.calls.map((call) => call[0]).join('')).toBe(source);
  expect(translate.mock.calls[1]).toEqual([tag + 'After!\n', 're!\n', queue.controller.signal]);
  expect(translate.mock.calls.at(-1)).toEqual(['Tail', 'er!\n', queue.controller.signal]);
});
it('buffers a fully wrapped response with the current part and translates it once at EOF', async () => {
  const translate = jest.fn(async (text: string, _previous: string) => text.replace('raw', '번역'));
  const queue = new SplitTranslation(options, { translate, progress: () => {} });
  queue.update('<status>raw</status>');
  expect(translate).not.toHaveBeenCalled();
  queue.update('<status>raw</status>', true);
  expect(await queue.completion).toBe('<status>번역</status>');
  expect(translate).toHaveBeenCalledTimes(1);
});
const header =
  '<mobile_header location="LAKE FOREST · HALAS HALL" time="1:15 PM · Thursday" atmosphere="Humid turf, harsh fluorescents" />';
it('sends the short mobile header and surrounding prose in one request', async () => {
  const translate = jest.fn(async (text: string) => text);
  const queue = new SplitTranslation(DEFAULT_SPLIT_OPTIONS, { translate, progress: () => {} });
  const source = header + '\n\nThe player stepped onto the turf.';
  queue.update(header);
  queue.update(source);
  expect(translate).not.toHaveBeenCalled();
  queue.update(source, true);
  expect(await queue.completion).toBe(source);
  expect(translate.mock.calls.map((call) => call[0])).toEqual([source]);
});
it('keeps short prose before and after a tag in the same part', async () => {
  const translate = jest.fn(async (text: string) => text);
  const queue = new SplitTranslation(DEFAULT_SPLIT_OPTIONS, { translate, progress: () => {} });
  queue.update('Before.\n<status>raw');
  expect(translate).not.toHaveBeenCalled();
  const source = 'Before.\n<status>raw</status>\nAfter.';
  queue.update(source, true);
  expect(await queue.completion).toBe(source);
  expect(translate.mock.calls.map((call) => call[0])).toEqual([source]);
});
it('starts a combined header/prose part at the normal streaming threshold and omits the header from later context', async () => {
  const translate = jest.fn(async (text: string, _previous: string) => text);
  const queue = new SplitTranslation(
    { ...DEFAULT_SPLIT_OPTIONS, chunkChars: 200, contextChars: 24 },
    { translate, progress: () => {} },
  );
  const prose = 'The player stepped onto the turf. '.repeat(10) + '\n\n';
  const source = header + '\n\n' + prose + 'Tail.';
  queue.update(header);
  expect(translate).not.toHaveBeenCalled();
  queue.update(source);
  expect(translate.mock.calls.map((call) => call[0])).toEqual([header + '\n\n' + prose]);
  queue.update(source, true);
  expect(await queue.completion).toBe(source);
  expect(translate.mock.calls[1][1]).toBe(prose.slice(-24));
});
it.each(['line', 'paragraph', 'sentence'] as const)(
  'skips %s boundaries inside nested blocks and quoted attributes',
  async (boundary) => {
    const translate = jest.fn(async (text: string) => text);
    const queue = new SplitTranslation({ ...options, boundary }, { translate, progress: () => {} });
    const tagged = '<status title="a > b.\n\nquoted"><item>First.\n\nSecond.</item></status>';
    const source = tagged + ' After.\n\nTail.';
    queue.update(source, true);
    expect(await queue.completion).toBe(source);
    expect(translate.mock.calls[0][0]).toBe(tagged + ' After.\n\n');
    expect(translate.mock.calls.map((call) => call[0]).join('')).toBe(source);
  },
);
it('does not add protection rules for code or macros', async () => {
  const translate = jest.fn(async (text: string) => text.toUpperCase());
  const queue = new SplitTranslation(options, { translate, progress: () => {} });
  queue.update('`code` {{macro}}', true);
  expect(await queue.completion).toBe('`CODE` {{MACRO}}');
  expect(translate).toHaveBeenCalledTimes(1);
});
