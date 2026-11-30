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
    setTimeout(() => {
      emit('End.');
      res.end('data: [DONE]\n\n');
    }, 900);
  } else {
    const input = JSON.stringify(body.messages);
    const translation =
      input.includes('Alpha source') && input.includes('Beta source')
        ? 'Whole translation'
        : input.includes('Alpha source')
          ? 'First translation'
          : input.includes('Beta source')
            ? 'Second translation'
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
      input.includes('Alpha source') ? 280 : 40,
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
const report = { host: 'SillyTavern release', provider: 'local mock OpenAI server', checks: [], errors: [] };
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
    await page.waitForFunction(() => !!SillyTavern.getContext().SlashCommandParser.commands['magic-translate']);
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
      if (ctx.SlashCommandParser.commands['magic-translate']) throw new Error('Command not removed');
      await manager.enableExtension('third-party/SillyTavern-Magic-Translation', false);
      await module.onEnable();
      if (document.querySelectorAll('.magic-translation-settings').length !== 1) throw new Error('Duplicate settings');
      if (document.querySelectorAll('#magic_translate_wand_container').length !== 1) throw new Error('Duplicate menu');
    }
    await ctx.eventSource.emit(ctx.eventTypes.STREAM_TOKEN_RECEIVED, 'sentinel');
    ctx.eventSource.removeListener(ctx.eventTypes.STREAM_TOKEN_RECEIVED, sentinel);
    return { sentinelCalls, settings: document.querySelectorAll('.magic-translation-settings').length };
  });
  assert.equal(lifecycle.sentinelCalls, 1);
  check('desktop lifecycle: disable/enable/idempotence and other listener preservation', lifecycle);
  await page.evaluate(async () => {
    const ctx = SillyTavern.getContext();
    const core = await import('/script.js');
    window.__hostReview = { core };
    const settings = ctx.extensionSettings.magicTranslation;
    settings.autoMode = 'none';
    settings.promptPresets.default.content = 'Translate only this fragment into English: {{prompt}}';
    await ctx.getCharacters();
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
      targetLanguage: 'en',
      autoMode: 'responses',
      splitTranslation: true,
      splitChunkChars: 100,
      splitBoundary: 'line',
      splitConcurrency: 2,
      splitContextChars: 0,
    });
    core.setOnlineStatus('mock-model');
    ctx.saveSettingsDebounced();
    document.querySelector('#send_textarea').value = 'Review request';
    window.__generationDone = false;
    window.__generation = ctx
      .generate('normal')
      .then(() => {
        window.__generationDone = true;
      })
      .catch((error) => {
        window.__generationError = error.message;
      });
  });
  await page.waitForFunction(
    () => document.querySelector('.magic_translation_preview_text')?.textContent.includes('First translation'),
    null,
    { timeout: 30000 },
  );
  const live = await page.evaluate(() => ({
    done: window.__generationDone,
    active: !!SillyTavern.getContext().streamingProcessor,
    text: document.querySelector('.magic_translation_preview_text')?.textContent,
  }));
  assert.equal(live.done, false);
  assert.equal(live.active, true);
  check('real main stream overlaps translation with ordered live preview', live);
  await page.screenshot({ path: artifacts + '/desktop-live.png' });
  await page.waitForFunction(() => window.__generationDone || window.__generationError, null, { timeout: 30000 });
  const saved = await page.evaluate(() => {
    const ctx = SillyTavern.getContext();
    const message = ctx.chat.at(-1);
    return {
      error: window.__generationError,
      source: message.mes,
      display: message.extra.display_text,
      swipeDisplay: message.swipe_info?.[message.swipe_id]?.extra?.display_text,
      previews: document.querySelectorAll('.magic_translation_preview').length,
    };
  });
  assert.equal(saved.error, undefined);
  assert.ok(saved.source.startsWith('Alpha source'));
  assert.ok(saved.display.includes('First translation'));
  assert.ok(saved.display.indexOf('First translation') < saved.display.indexOf('Second translation'));
  assert.equal(saved.swipeDisplay, saved.display);
  assert.equal(saved.previews, 0);
  check('final source preserved; display and active swipe saved; preview removed', saved);
  const beforeOff = requests.length;
  await page.evaluate(async () => {
    const ctx = SillyTavern.getContext();
    ctx.extensionSettings.magicTranslation.splitTranslation = false;
    const message = ctx.chat.at(-1);
    delete message.extra.display_text;
    await ctx.eventSource.emit(ctx.eventTypes.CHARACTER_MESSAGE_RENDERED, ctx.chat.length - 1);
  });
  assert.equal(requests.length - beforeOff, 1);
  check('OFF uses exactly one whole-message translation request');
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
