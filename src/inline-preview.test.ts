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
