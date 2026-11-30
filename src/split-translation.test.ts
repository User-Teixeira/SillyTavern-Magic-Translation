import {
  DEFAULT_SPLIT_OPTIONS,
  findSplitBoundary,
  normalizeSplitOptions,
  SplitTranslation,
} from './split-translation.js';

const options = { ...DEFAULT_SPLIT_OPTIONS, chunkChars: 5, contextChars: 4 };
const tick = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('split boundaries', () => {
  it('normalizes invalid settings and caps concurrency', () => {
    expect(
      normalizeSplitOptions({ chunkChars: NaN, concurrency: 100, contextChars: -1, boundary: 'invalid' as any }),
    ).toEqual({ chunkChars: 2000, concurrency: 8, contextChars: 0, boundary: 'line' });
  });

  it.each(['line', 'paragraph', 'sentence'] as const)(
    'reassembles every source character with %s boundaries',
    async (boundary) => {
      const source = 'First sentence.\n\nSecond sentence!\n\nLast sentence.';
      const sent: string[] = [];
      const queue = new SplitTranslation(
        { ...options, boundary },
        {
          translate: async (text) => {
            sent.push(text);
            return text;
          },
          progress: () => {},
        },
      );
      queue.update(source, true);
      expect(await queue.completion).toBe(source);
      expect(sent.join('')).toBe(source);
      expect(sent.length).toBeGreaterThan(1);
    },
  );
});

describe('translation queue', () => {
  it('publishes pending boundaries immediately, seals totals and removes completed-part indicators', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const translate = jest.fn((source: string) =>
      source.startsWith('First')
        ? first.promise
        : source.startsWith('Second')
          ? second.promise
          : Promise.resolve(source),
    );
    const progress = jest.fn();
    const queue = new SplitTranslation({ ...options, concurrency: 1 }, { translate, progress });
    queue.update('First!\nSecond!\nTail');
    expect(progress.mock.calls.at(-1)?.[3]).toMatchObject({
      pendingParts: [
        { index: 1, end: 7 },
        { index: 2, end: 15 },
      ],
      totalParts: undefined,
    });
    queue.update('First!\nSecond!\nTail', true);
    expect(progress.mock.calls.at(-1)?.[3]).toMatchObject({
      pendingParts: [
        { index: 1, end: 7 },
        { index: 2, end: 15 },
        { index: 3, end: 19 },
      ],
      totalParts: 3,
    });
    first.resolve('첫');
    await tick();
    expect(progress.mock.calls.at(-1)?.[3]).toMatchObject({
      pendingParts: [
        { index: 2, end: 10 },
        { index: 3, end: 14 },
      ],
      totalParts: 3,
    });
    second.resolve('둘');
    expect(await queue.completion).toBe('첫\n둘\nTail');
    expect(progress.mock.calls.at(-1)?.[3].pendingParts).toEqual([]);
  });
  it('places out-of-order translations at their own source spans and retains the growing raw tail', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    let calls = 0;
    const progress = jest.fn();
    const queue = new SplitTranslation(options, { translate: () => [first, second][calls++].promise, progress });
    queue.update('First!\nSecond!\nTail');
    second.resolve('두 번째');
    await tick();
    expect(progress.mock.calls.at(-1)?.[3].text).toBe('First!\n두 번째\nTail');
    queue.update('First!\nSecond!\nTail grows');
    expect(progress.mock.calls.at(-1)?.[3].text).toBe('First!\n두 번째\nTail grows');
    first.resolve('첫 번째');
    await tick();
    expect(progress.mock.calls.at(-1)?.[3].text).toBe('첫 번째\n두 번째\nTail grows');
    queue.abort();
  });
  it('starts translation before generation ends, caps parallelism and publishes in source order', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const third = deferred<string>();
    const requests = [first, second, third];
    let requestIndex = 0;
    const translate = jest.fn((_: string, __: string, ___: AbortSignal) => requests[requestIndex++].promise);
    const progress = jest.fn();
    const queue = new SplitTranslation(options, { translate, progress });
    queue.update('First!\nSecond!\nThird!\n');
    expect(translate).toHaveBeenCalledTimes(2);
    second.resolve('두번째');
    await tick();
    expect(translate).toHaveBeenCalledTimes(3);
    expect(progress.mock.calls.every((call) => call[0] === '')).toBe(true);
    first.resolve('첫번째');
    await tick();
    expect(progress.mock.calls.at(-1)?.[0]).toBe('첫번째\n두번째\n');
    third.resolve('세번째');
    queue.update('First!\nSecond!\nThird!\n', true);
    expect(await queue.completion).toBe('첫번째\n두번째\n세번째\n');
    expect(translate.mock.calls[1][1]).toBe('st!\n');
  });

  it('does not retranslate cumulative stream snapshots and flushes the final short tail', async () => {
    const translate = jest.fn(async (text: string) => text);
    const queue = new SplitTranslation(options, { translate, progress: () => {} });
    queue.update('First!\n');
    queue.update('First!\n');
    queue.update('First!\nTail', true);
    expect(await queue.completion).toBe('First!\nTail');
    expect(translate.mock.calls.map((call) => call[0])).toEqual(['First!\n', 'Tail']);
  });

  it('aborts every active request, never starts waiting work and ignores late results', async () => {
    const response = deferred<string>();
    const translate = jest.fn(() => response.promise);
    const progress = jest.fn();
    const queue = new SplitTranslation({ ...options, concurrency: 1 }, { translate, progress });
    queue.update('First!\nSecond!\nThird!\n', true);
    progress.mockClear(); // The initial pending status is visible before cancellation.
    queue.abort();
    expect(await queue.completion).toBeNull();
    response.resolve('late');
    await tick();
    expect(translate).toHaveBeenCalledTimes(1);
    expect(progress).not.toHaveBeenCalled();
  });

  it('fails atomically if a chunk fails and cancels its peers', async () => {
    const error = jest.fn();
    const queue = new SplitTranslation(options, { translate: async () => null, progress: () => {}, error });
    queue.update('First!\nSecond!\n', true);
    expect(await queue.completion).toBeNull();
    expect(queue.controller.signal.aborted).toBe(true);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
