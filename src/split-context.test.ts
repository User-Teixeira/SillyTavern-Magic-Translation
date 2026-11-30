import { createSplitContext } from './split-context.js';

const history = [
  { mes: 'OLDER', name: 'Other' },
  { mes: 'A'.repeat(1200), name: 'NPC', is_user: false },
  { mes: 'U'.repeat(100), name: 'Player', is_user: true },
];

describe('split reference context', () => {
  it('budgets the tail across the latest two messages in chronological order', () => {
    const result = createSplitContext(history, 1000)('');
    expect(result.history.map((message) => message.mes).join('\n\n')).toBe('A'.repeat(898) + '\n\n' + 'U'.repeat(100));
    expect(result.previousSource).toContain('[Assistant: NPC]');
    expect(result.previousSource).toContain('[User: Player]');
    expect(result.previousSource.indexOf('[Assistant: NPC]')).toBeLessThan(
      result.previousSource.indexOf('[User: Player]'),
    );
    expect(result.previousSource).not.toContain('OLDER');
    expect(history[1].mes).toHaveLength(1200);
  });

  it('uses only the latest message tail if it alone fills the budget', () => {
    const result = createSplitContext(history, 80)('');
    expect(result.history).toHaveLength(1);
    expect(result.history[0].mes).toBe('U'.repeat(80));
  });

  it('handles empty history, one message, empty messages and a zero budget', () => {
    expect(createSplitContext([], 1000)('').previousSource).toBe('');
    expect(createSplitContext([{ mes: 'one' }], 1000)('').history[0].mes).toBe('one');
    expect(createSplitContext([{ mes: 'one' }, { mes: '' }], 1000)('').history).toHaveLength(1);
    expect(createSplitContext(history, 0)('anything')).toEqual({ previousSource: '', history: [] });
  });

  it('disables references for every part without changing the saved character limit', () => {
    const next = createSplitContext(history, 1000, false);
    expect(next('')).toEqual({ previousSource: '', history: [] });
    expect(next('previous chunk')).toEqual({ previousSource: '', history: [] });
  });

  it('uses only preceding current source for later requests, independent of completion order', () => {
    const next = createSplitContext(history, 10);
    next('');
    expect(next('first part source')).toEqual({ previousSource: 'art source', history: [] });
    expect(next('second part source')).toEqual({ previousSource: 'art source', history: [] });
  });

  it('snapshots text so subsequent history edits cannot alter a pending reference', () => {
    const messages = [{ mes: 'original', name: 'NPC' }];
    const next = createSplitContext(messages, 100);
    messages[0].mes = 'edited';
    expect(next('').history[0].mes).toBe('original');
  });
});
