import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const bundle = readFileSync('dist/worker.js', 'utf8');
const extension = { id: 'voice', url: 'chrome-extension://voice/settings.html' };
const page = { id: 'voice', url: 'https://chatgpt.com/c/example', frameId: 0, documentId: 'doc', tab: { id: 7 } };
function fixture(fetch, overrides = {}, permissions = true) {
  let listener;
  let settings = {
    baseUrl: 'https://summary.example/v1', model: 'test-model', apiKey: 'test-model-key', automatic: true,
    voice: 'azure', azureRegion: 'eastasia', azureKey: 'test-speech-key', azureVoice: 'zh-CN-XiaoxiaoNeural',
    ...overrides,
  };
  const stored = { settings };
  const requested = [];
  const chrome = {
    runtime: {
      id: 'voice', getURL: name => 'chrome-extension://voice/' + name,
      onMessage: { addListener: fn => { listener = fn; } },
    },
    permissions: { contains: async ({ origins }) => { requested.push(...origins); return permissions; } },
    storage: { local: { async setAccessLevel() {},
      async get() { return stored; }, async set(value) { Object.assign(stored, value); },
    } },
    tabs: { async query() { return []; } },
  };
  runInNewContext(bundle, {
    chrome, fetch, URL, AbortController, AbortSignal, Uint8Array, btoa, TextEncoder,
  });
  return {
    requested,
    dispatch(request, sender = page) {
      return new Promise(resolve => { if (!listener(request, sender, resolve)) resolve(undefined); });
    },
  };
}

test('旧版语音设置被忽略，摘要只访问配置的站点，网页拿不到密钥', async () => {
  const calls = [];
  const worker = fixture(async (url, options) => {
    calls.push({ url: url.href, options });
    return Response.json({ choices: [{ message: { content: '结论：A & B < C' } }] });
  });
  const status = await worker.dispatch({ type: 'status' });
  assert.equal(status.configured, true);
  assert.equal('settings' in status, false);
  assert.equal(await worker.dispatch({ type: 'settings' }), undefined);
  assert.equal((await worker.dispatch({ type: 'settings' }, extension)).settings.model, 'test-model');
  const summary = await worker.dispatch({ type: 'generate', id: 'example', text: '要提炼的回复全文' });
  assert.equal(summary.summary.text, '结论：A & B < C');
  assert.equal(calls.length, 1);
  assert.equal('voice' in summary.summary, false);
  const { settings } = await worker.dispatch({ type: 'settings' }, extension);
  assert.equal('azureKey' in settings, false);
  assert.deepEqual(worker.requested, ['https://summary.example/*']);
  assert.equal(calls[0].url, 'https://summary.example/v1/chat/completions');
  assert.equal(JSON.parse(calls[0].options.body).messages[1].content, '要提炼的回复全文');
  assert.equal(calls[0].options.redirect, 'error');
});

test('服务拒绝鉴权或权限未授权时返回可操作错误', async () => {
  const unauthorized = fixture(async () => new Response(null, { status: 401 }));
  const result = await unauthorized.dispatch({ type: 'generate', id: 'example', text: '回复' });
  assert.match(result.error, /密钥无效/);
  const denied = fixture(() => assert.fail('未授权站点被调用'), {}, false);
  assert.match((await denied.dispatch({ type: 'generate', id: 'example', text: '回复' })).error, /授权/);
});

test('并发保存去重并保留不同版本，删除和清空只作用于当前会话', async () => {
  const worker = fixture(() => assert.fail('总结存储调用了外部服务'));
  const item = { turnId: 'turn-a', assistantId: 'answer-a', fingerprint: 'a'.repeat(64), text: '旧版总结' };
  const save = (entry, sessionId = 'example', sender = page) => worker.dispatch({ type: 'history:save', sessionId, entry }, sender);
  await Promise.all([save(item), save(item), save({ ...item, fingerprint: 'b'.repeat(64), text: '新版总结' })]);
  const list = await worker.dispatch({ type: 'history:list' });
  assert.equal(list.history.length, 2);
  assert.equal((await save(item, 'other')).ok, false);
  const other = { ...page, tab: { id: 8, url: 'https://chatgpt.com/c/other' } };
  await save({ ...item, text: '其他总结' }, 'other', other);
  const panel = { ...extension, tab: { id: 7, url: 'https://chatgpt.com/c/example' } };
  assert.equal((await worker.dispatch({ type: 'history:clear', sessionId: 'other' }, panel)).ok, false);
  await worker.dispatch({ type: 'history:delete', sessionId: 'example', id: list.history[0].id }, panel);
  assert.equal((await worker.dispatch({ type: 'history:list' })).history.length, 1);
  await worker.dispatch({ type: 'history:clear', sessionId: 'example' }, panel);
  assert.equal((await worker.dispatch({ type: 'history:list' })).history.length, 0);
  assert.equal((await worker.dispatch({ type: 'history:list' }, other)).history.length, 1);
});

test('兼容带标题的摘要和纯文本模型，标题与播报正文分开', async () => {
  const calls = [];
  const worker = fixture(async (url, options) => {
    calls.push(options.body);
    return calls.length === 1
      ? Response.json({ choices: [{ message: { content: JSON.stringify({ title: '复盘结论', text: '下一步是核对数字。' }) } }] })
      : Response.json({ choices: [{ message: { content: '纯文本简报。' } }] });
  });
  const result = await worker.dispatch({ type: 'generate', id: 'title', text: '对话正文' });
  assert.equal(result.summary.title, '复盘结论');
  assert.equal(result.summary.text, '下一步是核对数字。');
  const plain = await worker.dispatch({ type: 'generate', id: 'plain', text: '另一条回复' });
  assert.equal(plain.summary.title, '纯文本简报');
  assert.equal(plain.summary.text, '纯文本简报。');
});

test('摘要 JSON 截断时改用纯文本重试，返回可显示和播报的正文', async () => {
  for (const finishReason of ['length', undefined]) {
    const calls = [];
    const worker = fixture(async (_url, options) => {
      const request = JSON.parse(options.body);
      calls.push(request);
      return calls.length === 1
        ? Response.json({ choices: [{ finish_reason: finishReason, message: { content: '{"title":"复盘","text":"本轮总结还没写完' } }] })
        : Response.json({ choices: [{ finish_reason: 'stop', message: { content: '先核对目标，再安排复盘。' } }] });
    });
    const result = await worker.dispatch({ type: 'generate', id: 'retry-format', text: '这是一段原回复' });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.summary.text, '先核对目标，再安排复盘。');
    assert.equal(calls.length, 2);
    assert.match(calls[1].messages[0].content, /只输出.*纯文本/);
    assert.equal(calls[1].messages[1].content, calls[0].messages[1].content);
  }
});
