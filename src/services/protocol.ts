export const playbackSpeeds = [1, 1.2, 1.5, 2] as const;
export type PlaybackSpeed = typeof playbackSpeeds[number];
export function isPlaybackSpeed(value: unknown): value is PlaybackSpeed {
  return playbackSpeeds.some(speed => speed === value);
}

export interface SavedSummary {
  id: string;
  turnId: string;
  assistantId: string;
  fingerprint: string;
  title?: string;
  text: string;
  savedAt: number;
}

export type Notification = { type: 'settings-changed' } | { type: 'history-changed' };

export interface Settings {
  baseUrl: string;
  apiKey: string;
  model: string;
  automatic: boolean;
  speed: PlaybackSpeed;
}

export const defaults: Settings = {
  baseUrl: 'https://api.deepseek.com',
  apiKey: '',
  model: 'deepseek-flash',
  automatic: true,
  speed: 1,
};

export const previewText = '你好，这是一段中文语音简报。你可以在这里试听声音。';
export interface Summary { title?: string; text: string; }
export type Request =
  | { type: 'status' | 'settings' }
  | { type: 'generate'; id: string; text: string }
  | { type: 'cancel'; id: string }
  | { type: 'speed:set'; speed: PlaybackSpeed }
  | { type: 'history:list' }
  | { type: 'history:save'; sessionId: string; entry: Omit<SavedSummary, 'id' | 'savedAt'> }
  | { type: 'history:delete'; sessionId: string; id: string }
  | { type: 'history:clear'; sessionId: string }
  | { type: 'save' | 'test'; settings: Settings };
export type Response =
  | { ok: false; error: string }
  | { ok: true; configured?: boolean; automatic?: boolean; settings?: Settings; summary?: Summary; speed?: PlaybackSpeed; history?: SavedSummary[]; sessionId?: string };

export function summaryEndpoint(baseUrl: string): URL {
  let url: URL;
  try { url = new URL(baseUrl.trim()); }
  catch { throw new Error('请输入有效的 HTTPS API 地址。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('请输入有效的 HTTPS API 地址。');
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (!url.pathname.endsWith('/chat/completions')) url.pathname += '/chat/completions';
  return url;
}

export function originPattern(url: URL): string {
  // Chrome match patterns grant an HTTPS host independently of its port.
  return url.protocol + '//' + url.hostname + '/*';
}
