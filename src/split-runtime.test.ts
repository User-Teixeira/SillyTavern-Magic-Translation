import { SplitHost, SplitMessage, SplitRuntime } from './split-runtime.js';
import { DEFAULT_SPLIT_OPTIONS } from './split-translation.js';

const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
function setup() {
  const state = {
    enabled: true,
    automatic: true,
    chatId: 'chat-a',
    message: { mes: 'First!\nSecond!\n', swipe_id: 0 } as SplitMessage,
  };
  const translate = jest.fn<Promise<string | null>, [string, string, AbortSignal]>(async (text) => text.toUpperCase());
  const host: SplitHost = {
    enabled: () => state.enabled,
    automatic: () => state.automatic,
    options: () => ({ ...DEFAULT_SPLIT_OPTIONS, chunkChars: 5 }),
    chatId: () => state.chatId,
    message: () => state.message,
    source: (message) => message.mes,
    protection: () => [{ start: '<secret>', end: '</secret>', ignoreCase: false }],
    translator: () => translate,
    started: jest.fn(),
    ended: jest.fn(),
    preview: jest.fn(),
    clearPreview: jest.fn(),
    save: jest.fn(async () => {}),
    done: jest.fn(),
    error: jest.fn(),
  };
  return { state, host, translate, runtime: new SplitRuntime(host) };
}

describe('split runtime', () => {
  it('can retranslate an edited message after a cancelled generation', async () => {
    const { state, host, runtime } = setup();
    runtime.generationStarted('normal');
    runtime.stream(state.message.mes, 0, 'normal');
    runtime.stopGeneration(0);
    state.message.mes = 'Edited message.';
    runtime.invalidate(0);
    runtime.rendered(0);
    await tick();
    expect(host.save).toHaveBeenCalledWith(0, 'EDITED MESSAGE.');
  });
  it('does not overwrite display text changed by another extension in flight', async () => {
    const { state, host, translate, runtime } = setup();
    state.message.mes = 'single part';
    let resolve!: (text: string) => void;
    translate.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = runtime.translate(0);
    (state.message as any).extra = { display_text: 'foreign translation' };
    resolve('late translation');
    expect(await pending).toBe(false);
    expect(host.save).not.toHaveBeenCalled();
  });
  it('finalizes a regenerated live job even if its source matches an earlier completed message', async () => {
    const { state, host, runtime } = setup();
    runtime.rendered(0);
    await tick();
    runtime.generationStarted('regenerate');
    runtime.stream(state.message.mes, 0, 'regenerate');
    runtime.rendered(0);
    await tick();
    expect(host.save).toHaveBeenCalledTimes(2);
    expect(host.ended).toHaveBeenCalledTimes(2);
  });
  it('does not retry a failed live chunk on every token or a failed final job on duplicate events', async () => {
    const { state, host, translate, runtime } = setup();
    translate.mockResolvedValue(null);
    runtime.generationStarted('normal');
    runtime.stream('First!\n', 0, 'normal');
    await tick();
    runtime.stream(state.message.mes, 0, 'normal');
    expect(translate).toHaveBeenCalledTimes(1);
    runtime.rendered(0); // One final attempt is possible using the completed source.
    await tick();
    const count = translate.mock.calls.length;
    runtime.rendered(0);
    await tick();
    expect(translate).toHaveBeenCalledTimes(count);
    expect(host.save).not.toHaveBeenCalled();
    expect(host.error).toHaveBeenCalledTimes(2);
  });
  it('does nothing when disabled, leaving legacy handlers in control', async () => {
    const { state, host, translate, runtime } = setup();
    state.enabled = false;
    runtime.generationStarted('normal');
    runtime.stream(state.message.mes, 0, 'normal');
    expect(runtime.rendered(0)).toBe(false);
    await tick();
    expect(translate).not.toHaveBeenCalled();
    expect(host.started).not.toHaveBeenCalled();
    expect(host.save).not.toHaveBeenCalled();
  });

  it('uses live chunks once, then saves and emits completion only once', async () => {
    const { state, host, translate, runtime } = setup();
    runtime.generationStarted('normal');
    runtime.stream(state.message.mes, 0, 'normal');
    expect(translate).toHaveBeenCalledTimes(2);
    expect(runtime.rendered(0)).toBe(true);
    runtime.rendered(0);
    await tick();
    runtime.rendered(0);
    expect(translate).toHaveBeenCalledTimes(2);
    expect(host.save).toHaveBeenCalledTimes(1);
    expect(host.save).toHaveBeenCalledWith(0, 'FIRST!\nSECOND!\n');
    expect(host.done).toHaveBeenCalledTimes(1);
    expect(state.message.mes).toBe('First!\nSecond!\n');
  });

  it('starts before an excluded block closes and reuses early results on finalization', async () => {
    const { state, host, translate, runtime } = setup();
    runtime.generationStarted('normal');
    runtime.stream('First!\n<secret>private', 0, 'normal');
    expect(translate).toHaveBeenCalledTimes(1);
    state.message.mes = 'First!\n<secret>private\nnever send</secret>Second!\n';
    runtime.rendered(0);
    await tick();
    expect(translate.mock.calls.flatMap((call) => call.slice(0, 2)).join('')).not.toContain('private');
    expect(host.save).toHaveBeenCalledWith(0, 'FIRST!\n<secret>private\nnever send</secret>SECOND!\n');
    expect(translate).toHaveBeenCalledTimes(2);
  });

  it.each(['chat', 'message', 'swipe'] as const)('ignores late completion after a %s change', async (kind) => {
    const { state, host, translate, runtime } = setup();
    let resolve!: (text: string) => void;
    translate.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    runtime.rendered(0);
    if (kind === 'chat') state.chatId = 'chat-b';
    if (kind === 'message') state.message = { mes: state.message.mes, swipe_id: 0 };
    if (kind === 'swipe') state.message.swipe_id = 1;
    resolve('late');
    await tick();
    expect(host.save).not.toHaveBeenCalled();
    runtime.cancelAll();
  });

  it('stops active and waiting chunks and does not restart on the final render event', async () => {
    const { state, host, translate, runtime } = setup();
    const signals: AbortSignal[] = [];
    translate.mockImplementation((_text, _previous, signal) => {
      signals.push(signal);
      return new Promise(() => {});
    });
    runtime.generationStarted('normal');
    runtime.stream(state.message.mes + 'Third!\n', 0, 'normal');
    expect(runtime.stop(0)).toBe(true);
    runtime.rendered(0);
    await tick();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(translate).toHaveBeenCalledTimes(2);
    expect(host.save).not.toHaveBeenCalled();
    expect(host.ended).toHaveBeenCalledTimes(1);
  });

  it('supports manual and non-streaming translation with automatic mode off', async () => {
    const { state, host, runtime } = setup();
    state.automatic = false;
    expect(runtime.rendered(0)).toBe(false);
    expect(await runtime.translate(0)).toBe(true);
    expect(host.done).toHaveBeenCalledWith(0, false);
  });

  it('restarts a rewritten stream immediately instead of waiting for final text', async () => {
    const { state, host, translate, runtime } = setup();
    runtime.generationStarted('normal');
    runtime.stream('Wrong!\n', 0, 'normal');
    runtime.stream('Correct!\n', 0, 'normal');
    expect(translate).toHaveBeenCalledTimes(2);
    expect(translate.mock.calls[0][2].aborted).toBe(true);
    expect(translate.mock.calls[1][0]).toBe('Correct!\n');
    state.message.mes = 'Correct!\n';
    runtime.rendered(0);
    await tick();
    expect(host.save).toHaveBeenCalledTimes(1);
    expect(host.save).toHaveBeenCalledWith(0, 'CORRECT!\n');
  });

  it('ignores quiet/impersonate/dry-run streams and permits a new generation after stopping', async () => {
    const { state, translate, runtime } = setup();
    runtime.generationStarted('quiet');
    runtime.stream(state.message.mes, 0, 'quiet');
    runtime.generationStarted('normal', true);
    runtime.stream(state.message.mes, 0, 'normal');
    expect(translate).not.toHaveBeenCalled();
    runtime.generationStarted('normal');
    runtime.stopGeneration();
    runtime.rendered(0);
    expect(translate).not.toHaveBeenCalled();
    runtime.generationStarted('normal');
    runtime.stream(state.message.mes, 0, 'normal');
    runtime.rendered(0);
    await tick();
    expect(translate).toHaveBeenCalledTimes(2);
  });
});
