import { firstProtectedSpan, promptProtectedRanges, referenceText } from './split-protection.js';
import { DEFAULT_SPLIT_OPTIONS, SplitTranslation } from './split-translation.js';

const secret = { start: '<secret>', end: '</secret>', ignoreCase: false };
const options = { ...DEFAULT_SPLIT_OPTIONS, chunkChars: 100, contextChars: 1000 };
const script = { promptOnly: true, placement: [2], replaceString: '', findRegex: '/<secret>[\\s\\S]*?<\\/secret>/g' };
const tick = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

describe('local stream protection', () => {
  it('extracts literal ranges from applicable prompt exclusion regexes, not word replacements', () => {
    expect(promptProtectedRanges([script], 2)).toEqual([secret]);
    expect(promptProtectedRanges([{ ...script, findRegex: '/START.*?END/is' }], 2)).toEqual([
      { start: 'START', end: 'END', ignoreCase: true },
    ]);
    for (const altered of [
      { disabled: true },
      { promptOnly: false },
      { minDepth: 1 },
      { placement: [1] },
      { replaceString: '$1' },
      { substituteRegex: 1 },
      { findRegex: '/START.*?END/g' },
    ]) {
      expect(promptProtectedRanges([{ ...script, ...altered }], 2)).toEqual([]);
    }
    expect(promptProtectedRanges([script], 2, true)).toEqual([]);
  });

  it('recognizes escaped bracket markers and waits for their split opening marker', () => {
    const ranges = promptProtectedRanges([{ ...script, findRegex: '/\\[status\\][\\s\\S]*?\\[\\/status\\]/gi' }], 2);
    expect(ranges).toEqual([{ start: '[status]', end: '[/status]', ignoreCase: true }]);
    expect(firstProtectedSpan('Text.\n[sta', ranges)).toMatchObject({ start: 6 });
    expect(firstProtectedSpan('Text.\n[sta', ranges)?.end).toBeUndefined();
    expect(firstProtectedSpan('[STATUS]private[/STATUS]', ranges)?.end).toBe(24);
  });

  it('dispatches a short ordinary prefix before a still-open protected block', async () => {
    const translate = jest.fn(async (text: string) => text.toUpperCase());
    const progress = jest.fn();
    const queue = new SplitTranslation(options, { translate, progress }, [secret]);
    queue.update('Intro.\n<secret>private');
    expect(translate).toHaveBeenCalledTimes(1);
    expect(translate.mock.calls[0][0]).toBe('Intro.\n');
    await tick();
    expect(progress.mock.calls.at(-1)?.[3].text).toBe('INTRO.\n<secret>private');
    queue.update('Intro.\n<secret>private</secret>After.\n', true);
    expect(await queue.completion).toBe('INTRO.\n<secret>private</secret>AFTER.\n');
    expect(translate).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(translate.mock.calls)).not.toContain('private');
  });

  it('does not leak preserved blocks into previous-source context', async () => {
    const translate = jest.fn(async (text: string, _previous: string) => text.toUpperCase());
    const queue = new SplitTranslation(options, { translate, progress: () => {} }, [secret]);
    queue.update('Before.\n<secret>private</secret>After.\n', true);
    await queue.completion;
    expect(translate.mock.calls[1][1]).toBe('Before.\n');
  });

  it('holds only a pending marker tail without dispatching half a word on every token', async () => {
    const ranges = [{ start: 'START', end: 'END', ignoreCase: true }];
    const translate = jest.fn(async (text: string) => text);
    const queue = new SplitTranslation(options, { translate, progress: () => {} }, ranges);
    for (const text of ['T', 'Th', 'Thi', 'This', 'This is']) queue.update(text);
    expect(translate).not.toHaveBeenCalled();
    queue.update('This is ordinary.\nSTA');
    expect(translate).not.toHaveBeenCalled();
    queue.update('This is ordinary.\nSTARTprivateEND Done.', true);
    expect(translate.mock.calls[0][0]).toBe('This is ordinary.\n');
    expect(await queue.completion).toBe('This is ordinary.\nSTARTprivateEND Done.');
    expect(JSON.stringify(translate.mock.calls)).not.toContain('private');
  });

  it.each([
    ['```js\nconst secret = 7;\n', '```\n'],
    ['~~~js\nconst secret = 7;\n', '~~~\n'],
    ['<!-- secret', ' -->'],
    ['`secret', '`'],
    ['{{outer {{secret}}', '}}'],
  ])('preserves %s verbatim and translates its surrounding text early', async (open, close) => {
    const translate = jest.fn(async (text: string) => text.toUpperCase());
    const queue = new SplitTranslation(options, { translate, progress: () => {} });
    queue.update('Before.\n' + open);
    expect(translate).toHaveBeenCalledTimes(1);
    queue.update('Before.\n' + open + close + 'After.', true);
    expect(await queue.completion).toBe('BEFORE.\n' + open + close + 'AFTER.');
    expect(JSON.stringify(translate.mock.calls)).not.toContain('secret');
  });

  it('preserves unfinished protected tails at EOF without an API request', async () => {
    const translate = jest.fn(async (text: string) => text.toUpperCase());
    const queue = new SplitTranslation(options, { translate, progress: () => {} }, [secret]);
    queue.update('Before.\n<secret>private', true);
    expect(await queue.completion).toBe('BEFORE.\n<secret>private');
    expect(translate).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(translate.mock.calls)).not.toContain('private');
  });

  it('preserves HTML tags with quoted attributes without holding a surrounding HTML wrapper', async () => {
    const translate = jest.fn(async (text: string) => text.toUpperCase());
    const queue = new SplitTranslation({ ...options, chunkChars: 5 }, { translate, progress: () => {} });
    queue.update('<div title="a > b">First!\n');
    expect(translate).toHaveBeenCalledTimes(1);
    queue.update('<div title="a > b">First!\nSecond!</div>', true);
    expect(await queue.completion).toBe('<div title="a > b">FIRST!\nSECOND!</div>');
  });

  it('removes only protected spans from context, including an unfinished tail', () => {
    expect(referenceText('A <secret>private</secret> B `code` C <secret>pending', [secret])).toBe('A  B  C ');
  });

  it('retains source order when API replies finish in reverse order around preserved spans', async () => {
    const resolvers: Array<(text: string) => void> = [];
    const translate = jest.fn(() => new Promise<string>((resolve) => resolvers.push(resolve)));
    const queue = new SplitTranslation(options, { translate, progress: () => {} }, [secret]);
    queue.update('First.<secret>raw</secret>Second.', true);
    expect(translate).toHaveBeenCalledTimes(2);
    resolvers[1]('둘째.');
    resolvers[0]('첫째.');
    expect(await queue.completion).toBe('첫째.<secret>raw</secret>둘째.');
  });

  it('keeps completed translations when final cleanup trims only trailing whitespace', async () => {
    const translate = jest.fn(async (text: string) => text.toUpperCase());
    const queue = new SplitTranslation({ ...options, chunkChars: 5 }, { translate, progress: () => {} });
    queue.update('First!\nSecond!\n');
    await tick();
    expect(queue.update('First!\nSecond!', true)).toBe(true);
    expect(await queue.completion).toBe('FIRST!\nSECOND!');
    expect(translate).toHaveBeenCalledTimes(2);
  });

  it('also reconciles a trimmed final newline while its request is still pending', async () => {
    let resolve!: (text: string) => void;
    const translate = jest.fn(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    const queue = new SplitTranslation({ ...options, chunkChars: 5 }, { translate, progress: () => {} });
    queue.update('First!\n');
    queue.update('First!', true);
    resolve('FIRST!');
    expect(await queue.completion).toBe('FIRST!');
    expect(translate).toHaveBeenCalledTimes(1);
  });
});
