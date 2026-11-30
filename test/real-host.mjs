// Optional real-host compatibility test. No paid provider is contacted.
// ST_REVIEW_ROOT must point to an isolated SillyTavern checkout with this extension installed.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const stRoot = process.env.ST_REVIEW_ROOT;
if (!stRoot) throw new Error('Set ST_REVIEW_ROOT to an isolated SillyTavern checkout.');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const binary = process.env.BROWSER_BINARY_MODULE
  ? (await import(process.env.BROWSER_BINARY_MODULE)).default
  : undefined;
const artifacts = process.env.ST_REVIEW_ARTIFACTS ?? '/tmp/magic-translation-review-evidence';
await mkdir(artifacts, { recursive: true });
const requests = [];
const alpha = 'Alpha source sentence. '.repeat(7) + '\n\n';
const beta = 'Beta source sentence. '.repeat(7) + '\n\n';
const upstream = createServer(async (req, res) => {
  if (req.url?.endsWith('/models')) {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'mock-model' }] }));
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    res.end('{}');
    return;
  }
  requests.push(body);
  if (body.stream) {
    res.setHeader('Content-Type', 'text/event-stream');
    const emit = (content) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`);
    emit(alpha);
    setTimeout(() => emit(beta), 80);
    setTimeout(() => emit('<secret>MOCK_STATUS_TRANSLATE'), 110);
    setTimeout(() => emit('</secret>'), 1500);
    setTimeout(() => {
      emit('End.');
      res.end('data: [DONE]\n\n');
    }, 1800);
  } else {
    const input = JSON.stringify(body.messages);
    const translation =
      input.includes('Alpha source') && input.includes('Beta source')
        ? 'Whole translation'
        : input.includes('Alpha source')
          ? 'First translation'
          : input.includes('Beta source')
            ? 'Second translation'
            : input.includes('MOCK_STATUS_TRANSLATE')
              ? '<secret>Translated status</secret>Final translation'
              : 'Final translation';
    setTimeout(
      () => {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: translation }, finish_reason: 'stop' }],
          }),
        );
      },
      input.includes('Alpha source') ? 450 : 40,
    );
  }
});
await new Promise((resolve) => upstream.listen(8124, '127.0.0.1', resolve));
const server = spawn(
  process.execPath,
  [
    'server.js',
    '--port',
    '8123',
    '--browserLaunchEnabled',
    'false',
    '--dataRoot',
    process.env.ST_REVIEW_DATA ?? '/tmp/st-compat-data',
  ],
  { cwd: stRoot },
);
let serverLog = '';
server.stdout.on('data', (data) => {
  serverLog += data;
});
server.stderr.on('data', (data) => {
  serverLog += data;
});
let browser;
const report = {
  streamFadeIn: process.env.ST_REVIEW_FADE_IN === '1',
  host: 'SillyTavern release',
  provider: 'local mock OpenAI server',
  checks: [],
  errors: [],
};
const check = (name, data = {}) => {
  report.checks.push({ name, ...data });
  console.log('PASS', name);
};
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SillyTavern startup timeout')), 60000);
    server.stdout.on('data', (data) => {
      if (data.toString().includes('SillyTavern is listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('SillyTavern exited: ' + code));
    });
  });
  browser = await chromium.launch({
    executablePath: binary ? await binary.executablePath() : process.env.CHROMIUM_EXECUTABLE,
    headless: true,
    args: binary?.args ?? ['--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  const prepare = async (page) => {
    page.on('pageerror', (error) => report.errors.push(error.message));
    await page.route('**/api/horde/status', (route) => route.fulfill({ json: { ok: false } }));
    await page.route('**/api/horde/text-models', (route) => route.fulfill({ json: [] }));
    await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.splash-screen', { state: 'hidden', timeout: 45000 });
    await page
      .locator('dialog[open] .onboarding')
      .waitFor({ state: 'visible', timeout: 800 })
      .catch(() => {});
    if (await page.locator('dialog[open] .onboarding').isVisible()) {
      await page.locator('dialog[open] .popup-input:visible').fill('Review User');
      await page.locator('dialog[open] .popup-button-ok').click();
    }
    await page.evaluate(async () => {
      const { eventSource, event_types } = await import('/scripts/events.js');
      // APP_READY is replayed by the host for late subscribers.
      await new Promise((resolve) => eventSource.once(event_types.APP_READY, resolve));
    });
    await page.evaluate(async () => {
      const extension = await import('/scripts/extensions/third-party/SillyTavern-Magic-Translation/dist/index.js');
      await extension.onEnable();
    });
    await page.waitForSelector('.magic-translation-settings .prompt', { state: 'attached' });
  };
  await prepare(page);
  const lifecycle = await page.evaluate(async () => {
    const module = await import('/scripts/extensions/third-party/SillyTavern-Magic-Translation/dist/index.js');
    const ctx = SillyTavern.getContext();
    const manager = await import('/scripts/extensions.js');
    let sentinelCalls = 0;
    const sentinel = () => {
      sentinelCalls += 1;
    };
    ctx.eventSource.on(ctx.eventTypes.STREAM_TOKEN_RECEIVED, sentinel);
    for (let i = 0; i < 3; i++) {
      await manager.disableExtension('third-party/SillyTavern-Magic-Translation', false);
      if (document.querySelector('.magic-translation-settings')) throw new Error('Settings not removed');
      if (ctx.SlashCommandParser.commands['magic-translate']) throw new Error('Retired command');
      await manager.enableExtension('third-party/SillyTavern-Magic-Translation', false);
      await module.onEnable();
      if (document.querySelectorAll('.magic-translation-settings').length !== 1) throw new Error('Duplicate settings');
      if (document.querySelectorAll('#magic_translate_wand_container').length !== 0)
        throw new Error('Retired composer menu');
    }
    await ctx.eventSource.emit(ctx.eventTypes.STREAM_TOKEN_RECEIVED, 'sentinel');
    ctx.eventSource.removeListener(ctx.eventTypes.STREAM_TOKEN_RECEIVED, sentinel);
    return { sentinelCalls, settings: document.querySelectorAll('.magic-translation-settings').length };
  });
  assert.equal(lifecycle.sentinelCalls, 1);
  check('desktop lifecycle: disable/enable/idempotence and other listener preservation', lifecycle);
  await page.evaluate(async (fadeIn) => {
    const ctx = SillyTavern.getContext();
    const core = await import('/script.js');
    (await import('/scripts/power-user.js')).power_user.stream_fade_in = fadeIn;
    window.__hostReview = { core };
    const settings = ctx.extensionSettings.magicTranslation;
    settings.autoMode = 'none';
    settings.prompt = 'Translate only this fragment into English: {{prompt}}';
    // The initial application load owns the character-list refresh. Do not race a second refresh.
    await ctx.selectCharacterById(0);
    if (SillyTavern.getContext().characterId === undefined) throw new Error('Character selection did not complete');
    $('#main_api').val('openai').trigger('change');
    $('#chat_completion_source').val('custom').trigger('change');
    $('#custom_api_url_text').val('http://127.0.0.1:8124/v1').trigger('input');
    $('#custom_model_id').val('mock-model').trigger('input');
    $('#stream_toggle').prop('checked', true).trigger('change');
    Object.assign(ctx.chatCompletionSettings, {
      chat_completion_source: 'custom',
      custom_url: 'http://127.0.0.1:8124/v1',
      custom_model: 'mock-model',
      stream_openai: true,
    });
    const api = Object.entries(core.CONNECT_API_MAP).find(
      ([, value]) => value.selected === 'openai' && value.source === 'custom',
    )?.[0];
    if (!api) throw new Error('Custom API mapping not found');
    ctx.extensionSettings.connectionManager.profiles.push({
      id: 'mock-translator',
      name: 'Local mock translator',
      mode: 'cc',
      api,
      preset: 'Default',
      model: 'mock-model',
      'api-url': 'http://127.0.0.1:8124/v1',
    });
    Object.assign(settings, {
      profile: 'mock-translator',
      autoMode: 'responses',
      splitChunkChars: 100,
      splitBoundary: 'line',
      splitConcurrency: 2,
      splitContextChars: 0,
    });
    core.setOnlineStatus('mock-model');
    ctx.saveSettingsDebounced();
    document.querySelector('#send_textarea').value = 'Review request';
    ctx.eventSource.once(ctx.eventTypes.MESSAGE_RECEIVED, (id) => {
      ctx.chat[id].mes += '\nHOST_EDIT_AFTER_STREAM';
    });
    window.__generationDone = false;
    window.__generation = ctx
      .generate('normal')
      .then(() => {
        window.__generationDone = true;
      })
      .catch((error) => {
        window.__generationError = error.message;
      });
  }, process.env.ST_REVIEW_FADE_IN === '1');
  await page.waitForFunction(
    () => {
      const body = [...document.querySelectorAll('#chat .mes .mes_text')].at(-1);
      return (
        body?.hasAttribute('data-magic-translation-inline') &&
        body.textContent.includes('Second translation') &&
        body.textContent.includes('Alpha source')
      );
    },
    null,
    { timeout: 30000 },
  );
  const partial = await page.evaluate(() => {
    const ctx = SillyTavern.getContext();
    const body = [...document.querySelectorAll('#chat .mes .mes_text')].at(-1);
    return {
      text: body.textContent,
      source: ctx.chat.at(-1).mes,
      saved: ctx.chat.at(-1).extra.display_text,
      panels: document.querySelectorAll('.magic_translation_preview').length,
      header: body.closest('.mes').querySelector('.ch_name')?.textContent,
      markers: [...body.querySelectorAll('.magic_translation_part_status')].map((marker) => ({
        text: marker.textContent,
        align: getComputedStyle(marker).textAlign,
        width: marker.getBoundingClientRect().width,
      })),
    };
  });
  assert.ok(partial.text.indexOf('Alpha source') < partial.text.indexOf('Second translation'));
  assert.ok(!partial.text.includes('Beta source'));
  assert.ok(!partial.header.includes('Second translation'));
  assert.equal(partial.saved, undefined);
  assert.equal(partial.panels, 0);
  assert.deepEqual(partial.markers.map((marker) => marker.text), ['ˋ°•*⁀➷ 📨 1/…']);
  assert.ok(partial.markers.every((marker) => marker.align === 'right' && marker.width > 0));
  assert.ok(!partial.source.includes('📨'));
  await page.screenshot({ path: artifacts + '/desktop-pending-parts.png' });
  check('out-of-order chunk replaces its own source span inside the bubble without changing saved source', partial);
  await page.waitForFunction(
    () => [...document.querySelectorAll('#chat .mes .mes_text')].at(-1)?.textContent.includes('First translation'),
    null,
    { timeout: 30000 },
  );
  const live = await page.evaluate(() => ({
    done: window.__generationDone,
    active: !!SillyTavern.getContext().streamingProcessor,
    text: [...document.querySelectorAll('#chat .mes .mes_text')].at(-1)?.textContent,
    source: SillyTavern.getContext().chat.at(-1).mes,
    streamResult: SillyTavern.getContext().streamingProcessor?.result,
  }));
  assert.equal(live.done, false);
  assert.equal(live.active, true);
  assert.ok(live.text.indexOf('First translation') < live.text.indexOf('Second translation'));
  assert.ok(live.streamResult.includes('<secret>') && !live.streamResult.includes('</secret>'));
  check('real main stream overlaps translation while a tag block is still unclosed', live);
  await page.screenshot({ path: artifacts + '/desktop-live.png' });
  await page.waitForFunction(() => window.__generationDone || window.__generationError, null, { timeout: 30000 });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForTimeout(150);
  const saved = await page.evaluate(() => {
    const ctx = SillyTavern.getContext();
    const message = ctx.chat.at(-1);
    const body = [...document.querySelectorAll('#chat .mes .mes_text')].at(-1);
    return {
      error: window.__generationError,
      source: message.mes,
      display: message.extra.display_text,
      swipeDisplay: message.swipe_info?.[message.swipe_id]?.extra?.display_text,
      visibleText: body.textContent,
      inlineActive: body.hasAttribute('data-magic-translation-inline'),
      panels: document.querySelectorAll('.magic_translation_preview').length,
      markers: body.querySelectorAll('.magic_translation_part_status').length,
    };
  });
  assert.equal(saved.error, undefined);
  assert.ok(saved.source.startsWith('Alpha source'));
  assert.ok(saved.source.includes('HOST_EDIT_AFTER_STREAM'));
  assert.ok(!saved.display.includes('HOST_EDIT_AFTER_STREAM'));
  assert.ok(saved.display.includes('First translation'));
  assert.ok(saved.display.indexOf('First translation') < saved.display.indexOf('Second translation'));
  assert.equal(saved.swipeDisplay, saved.display);
  assert.equal(saved.panels, 0);
  assert.equal(saved.markers, 0);
  assert.ok(!saved.display.includes('📨'));
  assert.equal(saved.inlineActive, false);
  assert.ok(saved.display.includes('<secret>Translated status</secret>'));
  const liveRequests = requests.filter((request) => !request.stream);
  assert.equal(liveRequests.length, 3, 'Tags should share a request with surrounding prose');
  assert.equal(
    liveRequests.filter((request) => JSON.stringify(request.messages).includes('<secret>MOCK_STATUS_TRANSLATE</secret>'))
      .length,
    1,
  );
  assert.ok(
    saved.visibleText.includes('First translation') &&
      saved.visibleText.includes('Second translation') &&
      saved.visibleText.includes('Final translation'),
  );
  assert.ok(!saved.visibleText.includes('Alpha source') && !saved.visibleText.includes('Beta source'));
  check('final translation remains visible in the actual DOM after generation and next paints', saved);
  await page.screenshot({ path: artifacts + '/desktop-final.png' });
  const beforeManual = requests.length;
  await page.evaluate(() => {
    const ctx = SillyTavern.getContext();
    ctx.extensionSettings.magicTranslation.autoMode = 'none';
    const message = ctx.chat.at(-1);
    message.mes = 'Short manual request.';
    delete message.extra.display_text;
    ctx.updateMessageBlock(ctx.chat.length - 1, message);
    document.querySelector('#chat .mes.last_mes .mes_magic_translation_button').click();
  });
  await page.waitForFunction(() => SillyTavern.getContext().chat.at(-1).extra.display_text === 'Final translation');
  assert.equal(requests.length - beforeManual, 1);
  check('short manual translation uses the same engine with one request');
  const userTranslation = await page.evaluate(async () => {
    const ctx = SillyTavern.getContext();
    ctx.extensionSettings.magicTranslation.autoMode = 'inputs';
    document.querySelector('#send_textarea').value = 'USER_SOURCE_KEEP_ORIGINAL';
    await ctx.generate('normal');
    const id = ctx.chat.findIndex((message) => message.is_user && message.mes === 'USER_SOURCE_KEEP_ORIGINAL');
    const message = ctx.chat[id];
    window.__userTranslationId = id;
    return {
      source: message?.mes,
      display: message?.extra?.display_text,
      visible: document.querySelector(`#chat .mes[mesid="${id}"] .mes_text`)?.textContent,
    };
  });
  assert.equal(userTranslation.source, 'USER_SOURCE_KEEP_ORIGINAL');
  assert.equal(userTranslation.display, 'Final translation');
  assert.equal(userTranslation.visible, 'Final translation');
  const mainRequest = requests.filter((request) => request.stream).at(-1);
  assert.ok(mainRequest.messages.filter((message) => message.role === 'user').at(-1).content.includes('USER_SOURCE_KEEP_ORIGINAL'));
  check('automatic user translation preserves its source and sends the original to the main model', userTranslation);
  await page.evaluate(() => {
    document.querySelector(`#chat .mes[mesid="${window.__userTranslationId}"] .mes_magic_translation_button`).click();
  });
  await page.waitForFunction(() => {
    const message = SillyTavern.getContext().chat[window.__userTranslationId];
    return message.extra.display_text === undefined &&
      document.querySelector(`#chat .mes[mesid="${window.__userTranslationId}"] .mes_text`).textContent === 'USER_SOURCE_KEEP_ORIGINAL';
  });
  await page.evaluate(() => {
    const ctx = SillyTavern.getContext();
    ctx.extensionSettings.magicTranslation.autoMode = 'none';
    document.querySelector(`#chat .mes[mesid="${window.__userTranslationId}"] .mes_magic_translation_button`).click();
  });
  await page.waitForFunction(() => {
    const message = SillyTavern.getContext().chat[window.__userTranslationId];
    return message.mes === 'USER_SOURCE_KEEP_ORIGINAL' && message.extra.display_text === 'Final translation';
  });
  check('user globe button restores the original and manual retranslation leaves it intact');
  await page.evaluate(async () => {
    await SillyTavern.getContext().saveChat();
    SillyTavern.getContext().saveSettingsDebounced();
  });
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await prepare(mobile);
  const mobileState = await mobile.evaluate(async () => {
    const ctx = SillyTavern.getContext();
    const module = await import('/scripts/extensions/third-party/SillyTavern-Magic-Translation/dist/index.js');
    await module.onEnable();
    const panel = document.querySelector('.magic-translation-settings');
    // Layout is measured again after opening drawers through real pointer interaction below.
    return {
      width: innerWidth,
      panelWidth: panel.getBoundingClientRect().width,
      overflowingControls: [...panel.querySelectorAll('input,select,textarea')].filter(
        (element) => element.getBoundingClientRect().width > innerWidth,
      ).length,
      settings: document.querySelectorAll('.magic-translation-settings').length,
      restoredProfile: ctx.extensionSettings.magicTranslation.profile,
    };
  });
  await mobile.locator('#extensions-settings-button .drawer-toggle').click();
  await mobile.locator('.magic-translation-settings .inline-drawer-toggle').click();
  await mobile.locator('.magic-translation-settings .profile').scrollIntoViewIfNeeded();
  await mobile.waitForFunction(
    () => document.querySelector('.magic-translation-settings').getBoundingClientRect().height > 200,
    null,
    { timeout: 10000 },
  );
  await mobile.locator('.magic-translation-settings .profile').waitFor({ state: 'visible', timeout: 10000 });
  const measured = await mobile.evaluate(() => {
    const root = document.querySelector('.magic-translation-settings');
    return {
      panelWidth: root.getBoundingClientRect().width,
      panelHeight: root.getBoundingClientRect().height,
      profileWidth: root.querySelector('.profile').getBoundingClientRect().width,
      overflowingControls: [...root.querySelectorAll('input,select,textarea')].filter(
        (e) => e.getBoundingClientRect().width > innerWidth,
      ).length,
    };
  });
  assert.ok(measured.profileWidth > 100);
  assert.equal(measured.overflowingControls, 0);
  Object.assign(mobileState, measured);
  assert.equal(mobileState.settings, 1);
  assert.equal(mobileState.overflowingControls, 0);
  assert.equal(mobileState.restoredProfile, 'mock-translator');
  check('mobile emulation: one panel, saved settings restored, controls fit viewport', mobileState);
  await mobile.screenshot({ path: artifacts + '/mobile-settings.png' });
  await mobile.locator('#extensions-settings-button .drawer-toggle').click();
  await mobile.evaluate(async () => {
    const ctx = SillyTavern.getContext();
    const core = await import('/script.js');
    const settings = ctx.extensionSettings.magicTranslation;
    settings.autoMode = 'none';
    await ctx.selectCharacterById(0);
    const user = ctx.chat.find((message) => message.is_user && message.mes === 'USER_SOURCE_KEEP_ORIGINAL');
    window.__restoredUserTranslation = { source: user?.mes, display: user?.extra?.display_text };
    Object.assign(settings, {
      autoMode: 'responses',
      splitChunkChars: 100,
      splitContextChars: 0,
    });
    $('#main_api').val('openai').trigger('change');
    Object.assign(ctx.chatCompletionSettings, {
      chat_completion_source: 'custom',
      custom_url: 'http://127.0.0.1:8124/v1',
      custom_model: 'mock-model',
      stream_openai: true,
    });
    core.setOnlineStatus('mock-model');
    document.querySelector('#send_textarea').value = 'Mobile review request';
    window.__mobileDone = false;
    window.__mobileRequest = ctx
      .generate('normal')
      .then(() => {
        window.__mobileDone = true;
      })
      .catch((e) => {
        window.__mobileError = e.message;
      });
  });
  const restoredUser = await mobile.evaluate(() => window.__restoredUserTranslation);
  assert.equal(restoredUser.source, 'USER_SOURCE_KEEP_ORIGINAL');
  assert.equal(restoredUser.display, 'Final translation');
  check('reloading the saved chat retains the user original and separate translation', restoredUser);
  await mobile.waitForFunction(
    () => [...document.querySelectorAll('#chat .mes .mes_text')].at(-1)?.textContent.includes('First translation'),
    null,
    { timeout: 30000 },
  );
  const mobileLive = await mobile.evaluate(() => ({
    done: window.__mobileDone,
    text: [...document.querySelectorAll('#chat .mes .mes_text')].at(-1)?.textContent,
    panels: document.querySelectorAll('.magic_translation_preview').length,
  }));
  assert.equal(mobileLive.done, false);
  assert.equal(mobileLive.panels, 0);
  await mobile.screenshot({ path: artifacts + '/mobile-live.png' });
  await mobile.waitForFunction(() => window.__mobileDone || window.__mobileError, null, { timeout: 30000 });
  await mobile.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const mobileFinal = await mobile.evaluate(() => ({
    error: window.__mobileError,
    text: [...document.querySelectorAll('#chat .mes .mes_text')].at(-1)?.textContent,
  }));
  assert.equal(mobileFinal.error, undefined);
  assert.ok(mobileFinal.text.includes('First translation') && !mobileFinal.text.includes('Alpha source'));
  check('mobile touch viewport: inline translation during generation and final visible DOM', mobileFinal);
  await mobile.screenshot({ path: artifacts + '/mobile-final.png' });
  await page.evaluate(() => {
    const ctx = SillyTavern.getContext();
    ctx.extensionSettings.magicTranslation.autoMode = 'responses';
    document.querySelector('#send_textarea').value = 'Disable during live preview';
    window.__disableDone = false;
    window.__disableGeneration = ctx.generate('normal').then(() => {
      window.__disableDone = true;
    });
  });
  await page.waitForFunction(
    () => [...document.querySelectorAll('#chat .mes .mes_text')].at(-1)?.hasAttribute('data-magic-translation-inline'),
    null,
    { timeout: 30000 },
  );
  await page.evaluate(async () => {
    const manager = await import('/scripts/extensions.js');
    await manager.disableExtension('third-party/SillyTavern-Magic-Translation', false);
  });
  await page.waitForFunction(() => window.__disableDone, null, { timeout: 30000 });
  await page.waitForTimeout(100);
  const disabled = await page.evaluate(() => {
    const ctx = SillyTavern.getContext();
    const body = [...document.querySelectorAll('#chat .mes .mes_text')].at(-1);
    return {
      text: body.textContent,
      active: body.hasAttribute('data-magic-translation-inline'),
      display: ctx.chat.at(-1).extra.display_text,
      markers: body.querySelectorAll('.magic_translation_part_status').length,
    };
  });
  assert.equal(disabled.active, false);
  assert.equal(disabled.display, undefined);
  assert.equal(disabled.markers, 0);
  assert.ok(
    disabled.text.includes('Alpha source') &&
      disabled.text.includes('Beta source') &&
      !disabled.text.includes('translation'),
  );
  check('disable during live preview restores source and no late translation reappears', disabled);
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
} finally {
  await writeFile(artifacts + '/report.json', JSON.stringify(report, null, 2));
  await writeFile(artifacts + '/server.log', serverLog);
  console.log(JSON.stringify(report, null, 2));
  await browser?.close();
  server.kill();
  upstream.close();
}
