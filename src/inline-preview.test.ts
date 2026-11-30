/** @jest-environment jsdom */
import { InlinePreview } from './inline-preview.js';

const flush = async () => {
  await Promise.resolve();
  jest.advanceTimersByTime(20);
  await Promise.resolve();
};
function setup() {
  document.body.innerHTML =
    '<div id="chat"><div class="mes" mesid="0"><div class="ch_name"><small class="timestamp">timestamp</small></div><div class="mes_text">First original. Second original.</div></div></div>';
  const message: any = { mes: 'First original. Second original.', name: 'Character', swipe_id: 0, extra: {} };
  const ctx = { chatId: 'chat-a', characterId: 0, chat: [message] };
  const body = () => document.querySelector<HTMLElement>('#chat .mes_text')!;
  const format = jest.fn((text: string) => '<p>' + text.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</p>');
  const refresh = jest.fn(() => {
    body().textContent = ctx.chat[0].extra.display_text ?? ctx.chat[0].mes;
  });
  const preview = new InlinePreview({ current: () => ctx, format, refresh });
  return { message, ctx, body, format, refresh, preview };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  document.body.innerHTML = '';
});

describe('inline message-body preview', () => {
  it('places right-side status nodes at pending boundaries and updates an unknown total without changing text', async () => {
    const { body, preview, message } = setup();
    const text = 'First original. Second original.';
    const pending = [
      { index: 1, end: 15 },
      { index: 2, end: text.length },
    ];
    preview.update(0, text, pending);
    await flush();
    const markers = () => [...body().querySelectorAll('.magic_translation_part_status')];
    expect(markers().map((node) => node.textContent)).toEqual(['ˋ°•*⁀➷ 📨 1/…', 'ˋ°•*⁀➷ 📨 2/…']);
    expect(markers()[0].previousSibling?.textContent).toBe('First original.');
    expect(markers()[0].nextSibling?.textContent).toBe(' Second original.');
    expect(message.extra).toEqual({});
    expect(message.mes).toBe(text);
    preview.update(0, text, pending, 2);
    await flush();
    expect(markers().map((node) => node.textContent)).toEqual(['ˋ°•*⁀➷ 📨 1/2', 'ˋ°•*⁀➷ 📨 2/2']);
    preview.update(0, '첫 번역. Second original.', [{ index: 2, end: '첫 번역. Second original.'.length }], 2);
    await flush();
    expect(markers().map((node) => node.textContent)).toEqual(['ˋ°•*⁀➷ 📨 2/2']);
    preview.clear(0);
    expect(markers()).toEqual([]);
    expect(body().textContent).toBe(text);
    preview.dispose();
  });

  it('keeps complete markdown formatting across a boundary inside an unfinished emphasis prefix', async () => {
    const { body, preview, format } = setup();
    format.mockImplementation((text: string) =>
      text === '**First\nSecond**' ? '<p><strong>First\nSecond</strong></p>' : '<p>' + text + '</p>',
    );
    preview.update(0, '**First\nSecond**', [{ index: 1, end: 8 }], 2);
    await flush();
    expect(body().querySelectorAll('strong')).toHaveLength(1);
    expect(body().querySelector('strong')!.firstChild!.textContent).toBe('First');
    expect(body().querySelector('strong .magic_translation_part_status')).not.toBeNull();
    expect(body().querySelector('strong')!.lastChild!.textContent).toBe('\nSecond');
    preview.dispose();
  });

  it('inserts markers after a complete block and never inserts status syntax into formatter input', async () => {
    const { body, preview, format } = setup();
    format.mockImplementation((text: string) =>
      text === 'Code\nTail' ? '<pre><code>Code</code></pre><p>Tail</p>' : '<pre><code>Code</code></pre>',
    );
    preview.update(0, 'Code\nTail', [{ index: 1, end: 5 }], 2);
    await flush();
    expect(body().querySelector('pre')!.nextElementSibling?.className).toBe('magic_translation_part_status');
    expect(body().querySelector('pre')!.textContent).toBe('Code');
    expect(format.mock.calls.every((call) => !call[0].includes('📨'))).toBe(true);
    preview.dispose();
  });

  it('cleans markers on completion and also on a chat switch that prevents restoring the old body', async () => {
    const { body, preview, message, ctx } = setup();
    preview.update(0, 'Pending', [{ index: 1, end: 7 }], 1);
    await flush();
    message.extra.display_text = 'Saved translation';
    preview.commit(0, 'Saved translation');
    expect(body().querySelector('.magic_translation_part_status')).toBeNull();
    await flush();
    expect(body().textContent).toBe('Saved translation');
    preview.update(0, 'Pending again', [{ index: 1, end: 13 }], 1);
    await flush();
    ctx.chatId = 'new-chat';
    preview.clear(0);
    expect(body().querySelector('.magic_translation_part_status')).toBeNull();
    preview.dispose();
  });
  it('replaces text inside the existing bubble without a sibling panel or source/data mutation', async () => {
    const { message, body, preview } = setup();
    preview.update(0, '첫 번역. Second original.');
    await flush();
    expect(body().textContent).toBe('첫 번역. Second original.');
    expect(body().querySelector(':scope > p')).not.toBeNull();
    expect(document.querySelector('.timestamp')!.textContent).toBe('timestamp');
    expect(document.querySelector('.magic_translation_preview')).toBeNull();
    expect(message.mes).toBe('First original. Second original.');
    expect(message.extra.display_text).toBeUndefined();
    preview.dispose();
  });

  it('reapplies after host streaming redraws, without looping or deleting decorations inside its render', async () => {
    const { body, preview, format } = setup();
    preview.update(0, '첫 번역. Second original.');
    await flush();
    body().innerHTML = '<p>New English streamed by ST</p>';
    await flush();
    expect(body().textContent).toBe('첫 번역. Second original.');
    const calls = format.mock.calls.length;
    body().querySelector('p')!.append(document.createElement('button'));
    await flush();
    await flush();
    expect(format).toHaveBeenCalledTimes(calls);
    expect(body().querySelector('button')).not.toBeNull();
    preview.dispose();
  });

  it('updates the unprocessed English tail in the same body as new source arrives', async () => {
    const { body, preview } = setup();
    preview.update(0, '첫 번역. Second original.');
    await flush();
    preview.update(0, '첫 번역. Second original. New tail.');
    await flush();
    expect(body().textContent).toBe('첫 번역. Second original. New tail.');
    preview.dispose();
  });

  it('keeps the final translation visible even if a last host redraw follows the save', async () => {
    const { message, body, preview, refresh } = setup();
    preview.update(0, '첫 번역. Second original.');
    await flush();
    message.extra.display_text = '전체 번역.';
    refresh();
    preview.commit(0, '전체 번역.');
    preview.clear(0); // Runtime completion cleanup must not cancel final stabilization.
    body().textContent = message.mes;
    await flush();
    expect(body().textContent).toBe('전체 번역.');
    expect(body().hasAttribute('data-magic-translation-inline')).toBe(false);
    const calls = refresh.mock.calls.length;
    body().textContent = 'Later change by another extension';
    await flush();
    expect(refresh).toHaveBeenCalledTimes(calls);
    preview.dispose();
  });

  it('restores the normal message on cancellation and disconnects its observer', async () => {
    const { body, preview, message } = setup();
    preview.update(0, '첫 번역. Second original.');
    await flush();
    preview.clear(0);
    expect(body().textContent).toBe(message.mes);
    body().textContent = 'Host after cancel';
    await flush();
    expect(body().textContent).toBe('Host after cancel');
    preview.dispose();
  });

  it('disposes pending frames and observers when disabled', async () => {
    const { body, preview } = setup();
    preview.update(0, 'Not painted yet');
    preview.dispose();
    await flush();
    expect(body().textContent).toBe('First original. Second original.');
    preview.update(0, 'Must not return');
    await flush();
    expect(body().hasAttribute('data-magic-translation-inline')).toBe(false);
  });

  it('does not paint into a switched chat', async () => {
    const { ctx, body, preview, refresh } = setup();
    preview.update(0, 'Old translation');
    ctx.chatId = 'chat-b';
    ctx.chat[0] = { mes: 'New chat', extra: {} };
    body().textContent = 'New chat';
    await flush();
    expect(body().textContent).toBe('New chat');
    expect(refresh).not.toHaveBeenCalled();
    preview.dispose();
  });

  it('respects a later display replacement but does not compare edited source', async () => {
    const { message, body, preview, refresh } = setup();
    message.extra.display_text = 'Saved translation';
    preview.commit(0, 'Saved translation');
    message.extra.display_text = 'Foreign translation';
    body().textContent = 'Foreign translation';
    await flush();
    expect(refresh).not.toHaveBeenCalled();
    message.extra.display_text = 'Saved translation';
    preview.commit(0, 'Saved translation');
    message.mes = 'Edited source';
    await flush();
    expect(refresh).toHaveBeenCalledTimes(1);
    preview.dispose();
  });
});
