import { defaults, isPlaybackSpeed, originPattern, summaryEndpoint, type Request, type Response, type Settings } from './protocol';
import { conversationFor, history } from './history';
import { summarize } from './providers';

const securedStorage = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const work = new Map<string, AbortController>();

async function readSettings(): Promise<Settings> {
  await securedStorage;
  const { settings, playbackSpeed } = await chrome.storage.local.get(['settings', 'playbackSpeed']);
  return {
    baseUrl: settings?.baseUrl ?? defaults.baseUrl,
    apiKey: settings?.apiKey ?? defaults.apiKey,
    model: settings?.model ?? defaults.model,
    automatic: settings?.automatic ?? defaults.automatic,
    speed: isPlaybackSpeed(playbackSpeed) ? playbackSpeed : defaults.speed,
  };
}

function validate(settings: Settings) {
  if (!settings || typeof settings.apiKey !== 'string' || typeof settings.model !== 'string' ||
      typeof settings.baseUrl !== 'string' || typeof settings.automatic !== 'boolean') {
    throw new Error('设置格式无效。');
  }
  if (!settings.apiKey.trim() || !settings.model.trim()) throw new Error('请填写摘要服务密钥和模型。');
  summaryEndpoint(settings.baseUrl);
}

async function requireOrigin(url: URL) {
  if (!await chrome.permissions.contains({ origins: [originPattern(url)] })) {
    throw new Error('请在设置中授权此服务地址。');
  }
}

async function broadcast(type: 'settings-changed' | 'history-changed') {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id !== undefined) void chrome.tabs.sendMessage(tab.id, { type }).catch(() => {});
  }
}

async function handle(request: Request, source: string, tabUrl?: string): Promise<Response> {
  if (request.type === 'history:list' || request.type === 'history:save' ||
      request.type === 'history:delete' || request.type === 'history:clear') {
    await securedStorage;
    const result = await history(request, conversationFor(tabUrl));
    if (request.type !== 'history:list') await broadcast('history-changed');
    return result;
  }
  if (request.type === 'speed:set') {
    if (!isPlaybackSpeed(request.speed)) throw new Error('请选择支持的播放速度。');
    await securedStorage;
    await chrome.storage.local.set({ playbackSpeed: request.speed });
    await broadcast('settings-changed');
    return { ok: true };
  }
  if (request.type === 'cancel') {
    work.get(source + request.id)?.abort();
    return { ok: true };
  }
  if (request.type === 'generate') {
    if (typeof request.id !== 'string' || request.id.length > 64 || typeof request.text !== 'string' ||
        !request.text.trim() || request.text.length > 120_000) throw new Error('回复为空或过长，请缩短后再试。');
    const key = source + request.id;
    if (work.has(key)) throw new Error('简报正在生成。');
    const controller = new AbortController();
    work.set(key, controller);
    try {
      const settings = await readSettings();
      validate(settings);
      await requireOrigin(summaryEndpoint(settings.baseUrl));
      controller.signal.throwIfAborted();
      return { ok: true, summary: await summarize(settings, request.text, controller.signal) };
    } finally { work.delete(key); }
  }
  const settings = await readSettings();
  switch (request.type) {
    case 'status': {
      let configured = false;
      try { validate(settings); configured = true; } catch { /* incomplete form */ }
      return { ok: true, configured, automatic: settings.automatic, speed: settings.speed };
    }
    case 'settings':
      return { ok: true, settings };
    case 'save': {
      validate(request.settings);
      await requireOrigin(summaryEndpoint(request.settings.baseUrl));
      const { baseUrl, apiKey, model, automatic } = request.settings;
      await chrome.storage.local.set({ settings: { baseUrl, apiKey, model, automatic } });
      await broadcast('settings-changed');
      return { ok: true };
    }
    case 'test':
      validate(request.settings);
      await requireOrigin(summaryEndpoint(request.settings.baseUrl));
      await summarize(request.settings, '连接测试。', new AbortController().signal);
      return { ok: true };
    default:
      throw new Error('未知操作。');
  }
}

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (!request || sender.id !== chrome.runtime.id) return;
  const isSettings = sender.url === chrome.runtime.getURL('settings.html');
  const isPage = sender.tab?.id !== undefined && sender.frameId === 0 && sender.url?.startsWith('https://chatgpt.com/');
  const pageRequest = ['status', 'generate', 'cancel', 'speed:set', 'history:save', 'history:delete', 'history:clear'].includes(request.type);
  if (request.type === 'settings-changed' || request.type === 'history-changed') return;
  const shared = request.type.startsWith('history:') && request.type !== 'history:save';
  if (shared ? !isPage && !isSettings : pageRequest ? !isPage : !isSettings) return;
  void handle(request, JSON.stringify([sender.tab?.id, sender.documentId]), sender.tab?.url ?? (isPage ? sender.url : undefined)).then(respond, error => {
    respond({ ok: false, error: error instanceof Error ? error.message : '语音简报服务暂不可用。' });
  });
  return true;
});
