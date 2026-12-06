import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

const chromePath = process.env.CHROME_PATH || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
const bundle = resolve('dist/content.js');
const button = (page, name) => (['暂停', '继续', '点击播放'].includes(name)
  ? page.locator('ai-voice-briefing') : page).getByRole('button', { name, exact: true });
const turn = (id, text) => `<div data-turn-key="turn-${id}">
  <div data-content-search-unit-key="turn-${id}:0:user" data-chatgpt-search-message-ids="u-${id}">问题</div>
  <div data-content-search-unit-key="turn-${id}:2:assistant">
    <div data-chatgpt-selection-message-id="answer-${id}">${text}<span hidden>隐藏文字</span></div>
  </div></div>`;

async function fixture(t, { automatic = false, speed = 1, body = turn('a', '第一轮'), path = '/c/session-a' } = {}) {
  const browser = await chromium.launch({ executablePath: chromePath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.addInitScript(({ automatic, speed }) => {
    window.requests = [];
    window.stops = 0;
    window.speed = speed;
    window.cancellations = [];
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    window.spoken = [];
    const chrome = window.chrome ||= {};
    chrome.runtime = {
      getURL: (name) => 'https://fixture.invalid/' + name,
      onMessage: { addListener(listener) { window.notify = listener; } },
      async sendMessage(message) {
        if (message.type === 'cancel') window.cancellations.push(message.id);
        if (message.type === 'status') return { ok: true, configured: true, automatic, speed: window.speed };
        if (message.type === 'history:list' || message.type === 'history:save') {
          const sessionId = location.pathname.split('/').at(-1);
          const key = 'saved-' + sessionId;
          const history = JSON.parse(sessionStorage.getItem(key) ?? '[]');
          if (message.type === 'history:list') return { ok: true, sessionId, history };
          const id = JSON.stringify([message.entry.turnId, message.entry.assistantId, message.entry.fingerprint]);
          if (!history.some(item => item.id === id)) history.push({ ...message.entry, id, savedAt: Date.now() });
          sessionStorage.setItem(key, JSON.stringify(history));
        }
        if (message.type === 'generate') {
          window.requests.push(message.text);
          if (window.failure) return { ok: false, error: window.failure };
          if (window.delay) await new Promise(resolve => { window.release = resolve; });
          return { ok: true, summary: { title: message.text, text: '简报：' + message.text } };
        }
        return { ok: true };
      },
    };
    let speechPaused = false;
    window.speechStarts = 0;
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ lang: 'zh-CN', localService: true }],
      speak(utterance) {
        window.spoken.push(utterance.text);
        window.utterance = utterance;
        queueMicrotask(() => {
          if (window.blockAudio) utterance.onerror?.({ error: 'not-allowed' });
          else if (window.speechError) utterance.onerror?.({ error: 'synthesis-failed' });
          else if (!speechPaused && utterance.onstart) { window.speechStarts++; utterance.onstart(); }
        });
      },
      cancel() { window.stops++; }, pause() { speechPaused = true; }, resume() { speechPaused = false; },
    } });
  }, { automatic, speed });
  await page.route('https://chatgpt.com/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8', body: '<!doctype html><main>' + body + '</main>',
  }));
  await page.goto('https://chatgpt.com' + path);
  await page.addScriptTag({ path: bundle });
  return page;
}

test('加载 MV3 服务和设置页，真实 content script 显示逐轮入口', async () => {
  const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.service_worker, 'worker.js');
  const profile = mkdtempSync(join(tmpdir(), 'voice-briefing-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      executablePath: chromePath,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging'],
    });
    const browser = await context.browser().newBrowserCDPSession();
    const { id } = await browser.send('Extensions.loadUnpacked', { path: resolve('dist') });
    await context.route('https://chatgpt.com/**', route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body: '<main>' + turn('a', '真实注入') + '</main>',
    }));
    const page = context.pages()[0];
    await page.goto('https://chatgpt.com/c/example');
    await button(page, '播放简报').waitFor();
    await page.locator('ai-voice-briefing').getByRole('button', { name: '语音简报设置' }).click();
    const panel = page.frameLocator('iframe[title="语音简报设置"]');
    await panel.getByRole('button', { name: '保存设置' }).waitFor();
    await panel.locator('fieldset:enabled').waitFor();
    assert.equal(await panel.getByLabel('API 密钥', { exact: true }).getAttribute('type'), 'password');
    assert.equal(await panel.getByLabel('播报速度').count(), 0);
    assert.equal(await panel.getByLabel('语音来源').count(), 0);
    const testBox = await panel.getByRole('button', { name: '测试连接' }).boundingBox();
    const previewBox = await panel.getByRole('button', { name: '试听' }).boundingBox();
    assert.ok(previewBox.x > testBox.x + testBox.width && previewBox.y === testBox.y);
    assert.equal(await panel.getByRole('button', { name: '本会话总结' }).count(), 0);
    await panel.locator('html').evaluate(async () => {
      const row = { id:'a', turnId:'turn-a', assistantId:'answer-a', fingerprint:'0'.repeat(64),
        text:'本会话的旧版总结也可以回看。', savedAt: Date.now() };
      await chrome.storage.local.set({ summaryHistory: { example: [row], other: [{...row, text:'其他会话的总结' }] } });
    });
    await page.getByRole('button', { name: '收起本会话总结' }).click();
    await page.reload();
    const dock = page.getByRole('region', { name: '语音简报播放器' });
    await dock.getByLabel('播放速度').selectOption('1.2');
    await dock.getByRole('button', { name: '展开本会话总结' }).click();
    const historyPanel = dock.getByRole('region', { name: '本会话总结' });
    await historyPanel.locator('summary').getByText('本会话的旧版总结也可以回看').waitFor();
    await historyPanel.locator('summary').click();
    await historyPanel.getByText('本会话的旧版总结也可以回看。', { exact: true }).waitFor();
    assert.equal(await historyPanel.getByText('其他会话的总结').count(), 0);
    await page.evaluate(() => history.pushState({}, '', '/c/other'));
    await historyPanel.locator('summary').getByText('其他会话的总结').waitFor();
    assert.equal(await historyPanel.getByText('本会话的旧版总结也可以回看。').count(), 0);
    await page.evaluate(() => history.pushState({}, '', '/c/example'));
    await historyPanel.locator('summary').getByText('本会话的旧版总结也可以回看').waitFor();
    await historyPanel.getByRole('button', { name: '清空本会话' }).click();
    await historyPanel.getByRole('button', { name: '取消' }).click();
    await historyPanel.getByRole('button', { name: '删除', exact: true }).click();
    await historyPanel.getByText(/生成简报后/).waitFor();
    await page.reload();
    await page.waitForFunction(() =>
      document.querySelector('ai-voice-briefing-settings')?.shadowRoot.querySelector('select')?.value === '1.2');
    assert.ok(id);
  } finally {
    await context?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('点播只提取所选正文，暂停、继续及重挂载后复用语音', async t => {
  const page = await fixture(t, { body: turn('a', '第一轮') + turn('b', '第二轮') });
  await button(page, '播放简报').nth(1).waitFor();
  assert.deepEqual(await page.evaluate(() => window.requests), []);
  assert.equal(await page.getByText('捕获详情').count(), 0);
  await button(page, '播放简报').nth(1).click();
  await button(page, '暂停').click();
  await button(page, '继续').click();
  await button(page, '暂停').waitFor();
  await page.evaluate(html => { document.querySelector('main').innerHTML = html; }, turn('a', '第一轮') + turn('b', '第二轮'));
  await button(page, '暂停').waitFor();
  await page.evaluate(() => window.utterance.onend());
  await button(page, '重播简报').click();
  await button(page, '暂停').waitFor();
  assert.deepEqual(await page.evaluate(() => window.requests), ['第二轮']);
  assert.deepEqual(await page.evaluate(() => window.spoken), ['简报：第二轮', '简报：第二轮']);
});

test('自动模式跳过历史，等待新回复完成并串行播放，切换时清除音频', async t => {
  const page = await fixture(t, { automatic: true });
  await button(page, '播放简报').waitFor();
  const append = async (id, text) => {
    await page.evaluate(html => document.querySelector('main').insertAdjacentHTML('beforeend', html),
      '<button data-testid="stop-button">停止</button>' + turn(id, text));
    assert.deepEqual(await page.evaluate(() => window.requests), id === 'b' ? [] : ['第二轮']);
    await page.getByTestId('stop-button').evaluate(el => el.remove());
  };
  await append('b', '第二轮');
  await button(page, '暂停').waitFor();
  await append('c', '第三轮');
  await page.waitForFunction(() => window.requests.includes('第三轮'));
  assert.deepEqual(await page.evaluate(() => window.spoken), ['简报：第二轮']);
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('saved-session-a') ?? '[]').length === 2);
  assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-session-a')).map(item => item.title)), ['第二轮', '第三轮']);
  await page.evaluate(() => window.utterance.onend());
  await page.waitForFunction(() => window.spoken.length === 2);
  await page.evaluate(() => history.pushState({}, '', '/c/session-b'));
  await button(page, '暂停').waitFor({ state: 'detached' });
  await page.evaluate(html => { document.querySelector('main').innerHTML = html; }, turn('d', '另一会话'));
  await button(page, '播放简报').waitFor();
  assert.deepEqual(await page.evaluate(() => window.requests), ['第二轮', '第三轮']);
});

test('鉴权错误可重试，自动播放被阻止后复用已生成的总结', async t => {
  const page = await fixture(t);
  await page.evaluate(() => { window.failure = '摘要服务密钥无效'; });
  await button(page, '播放简报').click();
  await page.getByRole('alert').getByText('摘要服务密钥无效').waitFor();
  await page.evaluate(() => { window.failure = null; window.blockAudio = true; });
  await button(page, '重试').click();
  await button(page, '点击播放').waitFor();
  await page.getByRole('region', { name: 'AI 文本总结' }).getByText('简报：第一轮').waitFor();
  await page.evaluate(() => { window.blockAudio = false; });
  await button(page, '点击播放').click();
  await button(page, '暂停').waitFor();
  assert.deepEqual(await page.evaluate(() => window.requests), ['第一轮', '第一轮']);
});

test('切换会话取消未完成请求，迟到的结果不会播放', async t => {
  const page = await fixture(t);
  await page.evaluate(() => { window.delay = true; });
  await button(page, '播放简报').click();
  await page.waitForFunction(() => Boolean(window.release));
  await page.evaluate(() => history.pushState({}, '', '/c/session-b'));
  await page.waitForFunction(() => window.cancellations.length === 1);
  await page.evaluate(html => { document.querySelector('main').innerHTML = html; }, turn('b', '新会话'));
  await button(page, '播放简报').waitFor();
  await page.evaluate(() => window.release());
  assert.deepEqual(await page.evaluate(() => window.spoken), []);
});

test('加载时已经在生成的旧回复不会被自动播报，新回复重试后使用新版正文', async t => {
  const page = await fixture(t, { automatic: true, body: '<button data-testid="stop-button">停止</button>' + turn('a', '旧回复') });
  await page.getByTestId('stop-button').evaluate(el => el.remove());
  await button(page, '播放简报').waitFor();
  assert.deepEqual(await page.evaluate(() => window.requests), []);
  await page.evaluate(() => {
    document.querySelector('main').insertAdjacentHTML('afterbegin', '<button data-testid="stop-button">停止</button>');
  });
  await button(page, '播放简报').waitFor({ state: 'detached' });
  await page.evaluate(() => {
    const answer = document.querySelector('[data-chatgpt-selection-message-id]');
    answer.dataset.chatgptSelectionMessageId = 'retried';
    answer.textContent = '重试后的回复';
    document.querySelector('[data-testid="stop-button"]').remove();
  });
  await button(page, '暂停').waitFor();
  assert.deepEqual(await page.evaluate(() => window.requests), ['重试后的回复']);
});

test('从首页发送首条问题并进入会话后自动播报，后续挂载的历史不触发', async t => {
  const page = await fixture(t, {
    automatic: true, path: '/', body: '<button aria-label="发送">发送</button>',
  });
  await page.evaluate(html => {
    document.querySelector('[aria-label="发送"]').addEventListener('click', () => {
      document.querySelector('main').insertAdjacentHTML('beforeend', '<button data-testid="stop-button">停止</button>');
      history.pushState({}, '', '/c/new-session');
      document.querySelector('main').insertAdjacentHTML('beforeend', html);
    });
  }, turn('new', '新会话首轮'));
  await button(page, '发送').click();
  await page.getByTestId('stop-button').evaluate(el => el.remove());
  await button(page, '暂停').waitFor();
  await page.evaluate(html => document.querySelector('main').insertAdjacentHTML('afterbegin', html),
    turn('history', '滚动加载的历史回复'));
  await button(page, '播放简报').waitFor();
  assert.deepEqual(await page.evaluate(() => window.requests), ['新会话首轮']);
});

test('浏览器语音失败后保留当轮总结，用正文重试', async t => {
  const page = await fixture(t);
  await page.evaluate(() => { window.speechError = true; });
  await button(page, '播放简报').click();
  await page.getByRole('alert').getByText('浏览器语音播放失败。请重试。').waitFor();
  await page.getByRole('region', { name: 'AI 文本总结' }).getByText('简报：第一轮').waitFor();
  assert.equal(await page.getByText('捕获详情').count(), 0);
  await page.evaluate(() => { window.speechError = false; });
  await button(page, '重试').click();
  await button(page, '暂停').waitFor();
  assert.deepEqual(await page.evaluate(() => window.requests), ['第一轮']);
  assert.deepEqual(await page.evaluate(() => window.spoken), ['简报：第一轮', '简报：第一轮']);
});

test('打开再关闭浮动窗口，当前语音按已保存的速度继续播放', async t => {
  const page = await fixture(t, { speed: 1.5 });
  await button(page, '播放简报').click();
  await button(page, '暂停').waitFor();
  await page.locator('ai-voice-briefing').getByRole('button', { name: '语音简报设置' }).click();
  await button(page, '暂停').waitFor();
  await page.getByRole('button', { name: '收起本会话总结' }).click();
  assert.equal(await page.evaluate(() => window.utterance.rate), 1.5);
  assert.equal(await page.evaluate(() => window.spoken.length), 1);
  assert.equal(await page.evaluate(() => window.stops), 0);
});

test('手动生成的总结可刷新复用，回复改版后独立生成', async t => {
  const page = await fixture(t);
  await button(page, '播放简报').click();
  await button(page, '暂停').waitFor();
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('saved-session-a') ?? '[]').length === 1);
  await page.reload();
  await page.addScriptTag({ path: bundle });
  await button(page, '播放简报').waitFor();
  const dock = page.getByRole('region', { name: '语音简报播放器' });
  await dock.getByRole('button', { name: '展开本会话总结' }).click();
  await dock.getByRole('region', { name: '本会话总结' }).getByRole('button', { name: '播放', exact: true }).click();
  await page.locator('ai-voice-briefing').getByText('简报：第一轮', { exact: true }).waitFor();
  await button(page, '暂停').waitFor();
  assert.deepEqual(await page.evaluate(() => window.requests), []);
  await page.evaluate(() => {
    const message = document.querySelector('[data-chatgpt-selection-message-id]');
    message.textContent = '新版回复';
  });
  await button(page, '播放简报').click();
  await page.locator('ai-voice-briefing').getByText('简报：新版回复', { exact: true }).waitFor();
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('saved-session-a') ?? '[]').length === 2);
  await dock.getByText('版本 2', { exact: true }).waitFor();
  const older = dock.locator('li').filter({ hasText: '第一轮' });
  await older.getByRole('button', { name: '播放', exact: true }).click();
  const inline = page.locator('ai-voice-briefing');
  await inline.getByText('简报：第一轮', { exact: true }).waitFor();
  await inline.getByRole('button', { name: '暂停', exact: true }).click();
  await dock.locator('.dock').getByRole('button', { name: '继续', exact: true }).click();
  await page.evaluate(() => window.utterance.onend());
  await inline.getByText('简报：新版回复', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.requests), ['新版回复']);
});

test('滚动后暂停和继续保持同步，暂停时改速从下一段生效', async t => {
  const page = await fixture(t, { body: turn('a', '第一轮，第二个短语。') });
  await button(page, '播放简报').click();
  const player = page.getByRole('region', { name: '语音简报播放器' });
  await player.getByRole('button', { name: '暂停', exact: true }).waitFor();
  await page.evaluate(() => { document.body.style.minHeight = '2400px'; window.scrollTo(0, 1600); });
  await player.getByRole('button', { name: '暂停', exact: true }).click();
  await page.locator('ai-voice-briefing').getByRole('button', { name: '继续', exact: true }).waitFor();
  await player.getByLabel('播放速度').selectOption('2');
  assert.equal(await page.evaluate(() => window.spoken.length), 1);
  await player.getByRole('button', { name: '继续', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => [window.utterance.rate, window.speechStarts, window.stops]), [1, 1, 0]);
  await page.evaluate(() => window.utterance.onend());
  await page.waitForFunction(() => window.utterance.rate === 2 && window.speechStarts === 2);
  assert.deepEqual(await page.evaluate(() => window.spoken), ['简报：第一轮，', '第二个短语。']);
  assert.deepEqual(await page.evaluate(() => window.requests), ['第一轮，第二个短语。']);
});

test('连续变速不打断当前短句，下一句使用最后选定的倍速', async t => {
  const page = await fixture(t, { body: turn('a', '先核对目标。随后整理步骤。最后确认结果。') });
  const dock = page.getByRole('region', { name: '语音简报播放器' });
  const speed = dock.getByLabel('播放速度');
  await button(page, '播放简报').click();
  await dock.getByRole('button', { name: '暂停', exact: true }).waitFor();
  await page.evaluate(() => window.utterance.onend());
  await page.waitForFunction(() => window.utterance.text === '随后整理步骤。');
  await speed.selectOption('1.2');
  await speed.selectOption('2');
  assert.deepEqual(await page.evaluate(() => window.spoken), ['简报：先核对目标。', '随后整理步骤。']);
  assert.equal(await page.evaluate(() => window.stops), 0);
  await page.evaluate(() => window.utterance.onend());
  assert.deepEqual(await page.evaluate(() => [window.utterance.text, window.utterance.rate, window.requests.length]), ['最后确认结果。', 2, 1]);
});

test('窄屏长列表在浮窗内部滚动，深浅主题均不遮住控制条', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 320, height: 640 });
  const dock = page.getByRole('region', { name: '语音简报播放器' });
  await dock.getByRole('button', { name: '展开本会话总结' }).click();
  await page.evaluate(() => {
    const rows = Array.from({ length: 18 }, (_, i) => ({
      id: String(i), turnId: String(i), title: '项目总结 ' + i, text: '已生成的总结正文',
      savedAt: i, assistantId: String(i), fingerprint: 'a'.repeat(64),
    }));
    sessionStorage.setItem('saved-session-a', JSON.stringify(rows));
    window.notify({ type: 'history-changed' }, { id: chrome.runtime.id });
  });
  const list = dock.getByRole('list', { name: '总结列表' });
  await list.getByText('项目总结 17', { exact: true }).waitFor({ state: 'attached' });
  assert.ok(await list.evaluate(element => element.scrollHeight > element.clientHeight));
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    const box = await dock.boundingBox();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 320 && box.y + box.height <= 640);
    await dock.getByLabel('播放速度').selectOption('1.5');
  }
});

test('窄屏播放器避开 ChatGPT 输入框，拖动和输入框变高后仍可操作', async t => {
  const page = await fixture(t);
  await page.setViewportSize({ width: 1440, height: 900 });
  const player = page.getByRole('region', { name: '语音简报播放器' });
  const desktop = await player.boundingBox();
  assert.ok(desktop.width <= 44);
  await page.setViewportSize({ width: 390, height: 640 });
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend',
      '<form id="test-compose" style="position:fixed;bottom:12px;left:12px;right:12px;height:90px"><textarea id="prompt-textarea" style="height:100%;width:100%"></textarea></form>');
  });
  const safe = () => page.waitForFunction(() => {
    const dock = document.querySelector('ai-voice-briefing-settings').getBoundingClientRect();
    const composer = document.querySelector('#test-compose').getBoundingClientRect();
    return dock.x >= 0 && dock.right <= innerWidth && dock.y >= 0 && dock.bottom + 5 <= composer.top;
  }, null, { timeout: 3000 });
  await safe();
  const handle = player.getByRole('button', { name: '移动播放器' });
  const before = await player.boundingBox();
  assert.ok(before.width <= 38 && before.width < desktop.width && before.x + before.width >= 380);
  const grip = await handle.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x - 65, grip.y + 125, { steps: 8 });
  await page.mouse.up();
  await safe();
  assert.ok((await player.boundingBox()).x < before.x - 25);
  await button(page, '播放简报').click();
  const pause = player.getByRole('button', { name: '暂停', exact: true });
  await pause.locator('.playback-icon.pause').waitFor();
  assert.equal(await player.getByText('第一轮', { exact: true }).count(), 0);
  await pause.click();
  await player.getByRole('button', { name: '继续', exact: true }).locator('.playback-icon.play').waitFor();
  await player.getByRole('button', { name: '展开本会话总结' }).click();
  await safe();
  const settings = await player.getByRole('button', { name: '语音简报设置' }).boundingBox();
  assert.ok(settings.x + settings.width <= 390);
  await player.locator('time[datetime]').waitFor();
  await player.getByText('第一轮', { exact: true }).waitFor();
  await page.evaluate(() => { document.querySelector('#test-compose').style.height = '235px'; });
  await safe();
  await page.locator('#prompt-textarea').fill('输入框仍可操作');
});

test('内嵌播放器位于反馈栏之前，并与胶囊同步倍速和历史轮次', async t => {
  const page = await fixture(t, { body: turn('a', '第一轮。下一句。') + turn('b', '第二轮') });
  const cards = page.locator('ai-voice-briefing');
  const dock = page.getByRole('region', { name: '语音简报播放器' });
  await button(page, '播放简报').nth(0).waitFor();
  await page.evaluate(() => {
    const reply = document.querySelector('[data-content-search-unit-key$=":assistant"]');
    reply.insertAdjacentHTML('beforeend', '<div role="group"><button data-testid="good-response-turn-action-button">赞</button></div>');
  });
  await page.waitForFunction(() => {
    const host = document.querySelector('ai-voice-briefing');
    return host?.nextElementSibling?.matches('[role="group"]');
  }, null, { timeout: 1500 });
  await cards.nth(0).getByRole('button', { name: '播放简报' }).click();
  const progress = cards.nth(0).getByRole('slider', { name: '语音播放进度' });
  await page.waitForFunction(() => document.querySelector('ai-voice-briefing').shadowRoot.querySelector('input[type=range]').value > 0);
  await dock.getByRole('button', { name: '暂停', exact: true }).click();
  await cards.nth(0).getByRole('button', { name: '继续', exact: true }).waitFor();
  const pausedProgress = await progress.inputValue();
  await page.waitForTimeout(300);
  assert.equal(await progress.inputValue(), pausedProgress);
  await cards.nth(0).getByLabel('播放速度').selectOption('1.5');
  assert.equal(await dock.getByLabel('播放速度').inputValue(), '1.5');
  await dock.getByLabel('播放速度').selectOption('2');
  assert.equal(await cards.nth(0).getByLabel('播放速度').inputValue(), '2');
  await cards.nth(1).getByRole('button', { name: '播放简报' }).click();
  await cards.nth(1).getByRole('button', { name: '历史记录' }).click();
  const history = dock.getByRole('region', { name: '本会话总结' });
  await history.locator('li').filter({ hasText: '第一轮' }).getByRole('button', { name: '播放', exact: true }).click();
  await cards.nth(0).getByRole('button', { name: '暂停', exact: true }).waitFor();
  assert.match(await dock.locator('.dock').getByRole('button', { name: '暂停', exact: true }).getAttribute('title'), /第一轮/);
  await dock.getByRole('button', { name: '收起本会话总结' }).click();
  await history.waitFor({ state: 'hidden' });
  assert.equal(await dock.getByRole('button', { name: '语音简报设置' }).count(), 0);
  await page.evaluate(() => { window.utterance.onend(); window.utterance.onend(); });
  await cards.nth(0).getByText('已生成', { exact: true }).waitFor();
  assert.equal(await progress.inputValue(), '100');
  assert.deepEqual(await page.evaluate(() => window.requests), ['第一轮。下一句。', '第二轮']);
});

test('拖动进度能跳过已读内容，暂停定位后由胶囊从新位置继续', async t => {
  const page = await fixture(t, { body: turn('a', '开头先说明背景。中间核对数据。结尾给出下一步计划。') });
  const inline = page.locator('ai-voice-briefing');
  const dock = page.getByRole('region', { name: '语音简报播放器' });
  await button(page, '播放简报').click();
  await dock.getByRole('button', { name: '暂停', exact: true }).waitFor();
  const slider = inline.getByRole('slider', { name: '语音播放进度' });
  await slider.waitFor({ timeout: 1500 });
  const box = await slider.boundingBox();
  await page.mouse.move(box.x + 8, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .78, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => window.spoken.length === 2 && /计划/.test(window.utterance.text));
  await dock.getByRole('button', { name: '暂停', exact: true }).click();
  await slider.press('Home');
  assert.equal(await page.evaluate(() => window.spoken.length), 2);
  await dock.getByRole('button', { name: '继续', exact: true }).click();
  await page.waitForFunction(() => window.spoken.length === 3 && window.utterance.text === '简报：开头先说明背景。');
  await page.evaluate(() => { for (let i = 0; i < 3; i++) window.utterance.onend(); });
  const replay = inline.getByRole('button', { name: '重播简报' });
  await replay.locator('.playback-icon.play').waitFor();
  await slider.press('End');
  await replay.waitFor();
  await replay.click();
  await page.waitForFunction(() => window.spoken.length === 6 && window.utterance.text === '简报：开头先说明背景。');
  assert.deepEqual(await page.evaluate(() => window.requests), ['开头先说明背景。中间核对数据。结尾给出下一步计划。']);
});
