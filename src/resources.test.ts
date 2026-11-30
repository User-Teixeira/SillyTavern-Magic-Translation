import { ExtensionResources } from './resources.js';
import { syncTranslationToSwipe, chatIdentity } from './message-state.js';

describe('SillyTavern resource ownership', () => {
  it('unregisters only owned listeners and makes disposal idempotent', () => {
    const listeners = new Set<(...args: any[]) => any>();
    const other = jest.fn();
    listeners.add(other);
    const bus = {
      on: (_event: string, callback: (...args: any[]) => any) => listeners.add(callback),
      removeListener: (_event: string, callback: (...args: any[]) => any) => listeners.delete(callback),
    };
    const resources = new ExtensionResources();
    const token = resources.begin();
    resources.listen(bus, 'event', () => {});
    resources.dispose();
    resources.dispose();
    expect([...listeners]).toEqual([other]);
    expect(resources.isCurrent(token)).toBe(false);
  });

  it('isolates extension event failures so the host event can continue', async () => {
    let callback!: () => any;
    const bus = {
      on: (_: string, fn: () => any) => {
        callback = fn;
      },
      removeListener: () => {},
    };
    const resources = new ExtensionResources();
    resources.begin();
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    resources.listen(bus, 'event', async () => {
      throw new Error('extension failure');
    });
    await expect(callback()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it.each([false, true])(
    'retains source and other swipes while saving the current swipe translation (is_user=%s)',
    (is_user) => {
      const message = {
        mes: 'source',
        is_user,
        swipe_id: 1,
        extra: { display_text: 'translation', other: 7 },
        swipe_info: [{ extra: { display_text: 'other translation' } }, { send_date: 'date', extra: {} }],
      };
      syncTranslationToSwipe(message);
      expect(message.mes).toBe('source');
      expect(message.swipe_info[0].extra.display_text).toBe('other translation');
      expect(message.swipe_info[1].extra).toEqual(message.extra);
      expect(message.swipe_info[1].extra).not.toBe(message.extra);
      expect(message.swipe_info[1].send_date).toBe('date');
    },
  );

  it('distinguishes characters and groups even when chat filenames match', () => {
    expect(chatIdentity({ characterId: 1, chatId: 'same' })).not.toBe(chatIdentity({ characterId: 2, chatId: 'same' }));
    expect(chatIdentity({ groupId: 1, chatId: 'same' })).not.toBe(chatIdentity({ characterId: 1, chatId: 'same' }));
  });
});
