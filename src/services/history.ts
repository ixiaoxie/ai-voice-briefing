import { summaryTitle } from './summary-title';
import type { Request, Response, SavedSummary } from './protocol';

export type HistoryRequest = Extract<Request, { type: `history:${string}` }>;
let pending = Promise.resolve();
const maxBytes = 5 * 1024 * 1024;

export function conversationFor(tabUrl?: string): string | undefined {
  if (!tabUrl) return;
  const url = new URL(tabUrl);
  if (url.origin !== 'https://chatgpt.com' || url.searchParams.get('temporary-chat') === 'true') return;
  return url.pathname.match(/(?:^|\/)c\/([\w-]+)\/?$/)?.[1];
}

export async function history(request: HistoryRequest, sessionId?: string): Promise<Response> {
  if (request.type === 'history:list') {
    if (!sessionId) return { ok: true, history: [] };
    await pending;
    const { summaryHistory } = await chrome.storage.local.get('summaryHistory');
    const records = summaryHistory?.[sessionId];
    return { ok: true, history: Array.isArray(records) ? records : [], sessionId };
  }
  if (!sessionId || sessionId !== request.sessionId) throw new Error('当前会话已切换，或没有可保存的会话。');
  // Serialize read/modify/write across conversations and tabs.
  const update = pending.then(async () => {
    const stored = (await chrome.storage.local.get('summaryHistory')).summaryHistory;
    const all: Record<string, SavedSummary[]> = Object.assign(Object.create(null), stored);
    let entries = all[sessionId] ?? [];
    if (request.type === 'history:save') {
      const item = request.entry;
      if (!item || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 4000 ||
          typeof item.turnId !== 'string' || !item.turnId || item.turnId.length > 200 ||
          typeof item.assistantId !== 'string' || !item.assistantId || item.assistantId.length > 200 ||
          typeof item.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(item.fingerprint)) {
        throw new Error('这条回复缺少可用于回看的稳定标识。');
      }
      const { turnId, assistantId, fingerprint, text } = item;
      const title = summaryTitle(text, typeof item.title === 'string' ? item.title : undefined);
      const id = JSON.stringify([turnId, assistantId, fingerprint]);
      if (!entries.some(entry => entry.id === id)) entries = [...entries, { id, turnId, assistantId, fingerprint, title, text, savedAt: Date.now() }];
    } else if (request.type === 'history:delete') {
      entries = entries.filter(entry => entry.id !== request.id);
    } else {
      entries = [];
    }
    if (entries.length) all[sessionId] = entries;
    else delete all[sessionId];
    if (request.type === 'history:save' && new TextEncoder().encode(JSON.stringify(all)).length > maxBytes) {
      throw new Error('已达到总结存储上限。请先删除不再需要的总结。');
    }
    await chrome.storage.local.set({ summaryHistory: all });
  });
  pending = update.catch(() => {});
  await update;
  return { ok: true, sessionId };
}
