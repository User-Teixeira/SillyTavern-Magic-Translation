/** @jest-environment jsdom */
import $ from 'jquery';
import { bindSplitSettings, DEFAULT_SPLIT_SETTINGS } from './split-integration.js';

jest.mock('./config.js', () => ({ context: {} }));

describe('split context controls', () => {
  it('persists the checkbox, cancels pending work and preserves the character limit across toggles', () => {
    document.body.innerHTML = `
      <div class="magic-translation-settings">
        <input type="checkbox" class="split_translation">
        <div class="split_translation_options">
          <input type="checkbox" class="split_use_context">
          <input type="number" class="split_context_chars">
          <input type="number" class="split_chunk_chars">
          <input type="number" class="split_concurrency">
          <select class="split_boundary"><option value="line">Line</option></select>
        </div>
      </div>`;
    (globalThis as any).$ = $;
    const settings = { ...DEFAULT_SPLIT_SETTINGS, splitTranslation: true, splitContextChars: 700 };
    const save = jest.fn();
    const cancel = jest.fn();
    bindSplitSettings(settings, save, cancel);
    expect($('.split_use_context').prop('checked')).toBe(true);
    $('.split_use_context').prop('checked', false).trigger('change');
    expect(settings.splitUseContext).toBe(false);
    expect(settings.splitContextChars).toBe(700);
    expect($('.split_context_chars').prop('disabled')).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    $('.split_use_context').prop('checked', true).trigger('change');
    expect($('.split_context_chars').prop('disabled')).toBe(false);
    expect(settings.splitContextChars).toBe(700);
    $('.split_translation').prop('checked', false).trigger('change');
    expect($('.split_use_context').prop('disabled')).toBe(true);
    $('.split_translation').prop('checked', true).trigger('change');
    expect($('.split_use_context').prop('disabled')).toBe(false);
  });
});
