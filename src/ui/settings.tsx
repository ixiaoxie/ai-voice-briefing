import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { playBriefing, type Player } from '../core/player';
import { defaults, originPattern, previewText, summaryEndpoint, type Settings } from '../services/protocol';
import './settings.css';

function previewState(playing: boolean) {
  if (window.parent !== window) window.parent.postMessage({ type: 'briefing-preview', playing }, 'https://chatgpt.com');
}

function Panel() {
  const [settings, setSettings] = useState(defaults);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState(false);
  const player = useRef<Player | undefined>(undefined);
  useEffect(() => {
    window.speechSynthesis?.getVoices();
    const stop = () => { player.current?.stop(); previewState(false); };
    window.addEventListener('pagehide', stop);
    void chrome.runtime.sendMessage({ type: 'settings' }).then(value => {
      if (!value.ok) throw new Error(value.error);
      if (value.settings) setSettings(value.settings);
      setReady(true);
    }).catch(() => { setError(true); setStatus('无法读取设置，请重新打开。'); });
    return () => { window.removeEventListener('pagehide', stop); stop(); };
  }, []);

  function field<K extends keyof Settings>(key: K, value: Settings[K]) {
    setSettings(current => ({ ...current, [key]: value }));
    player.current?.stop();
    previewState(false);
    setStatus('');
  }

  function listen() {
    player.current?.stop();
    setError(false);
    previewState(true);
    player.current = playBriefing(previewText, {
      start: () => setStatus('正在试听'),
      end: () => { previewState(false); setStatus('试听结束'); },
      blocked: () => { previewState(false); setStatus('浏览器阻止了播放，请再次点「试听」。'); },
      error: message => { previewState(false); setError(true); setStatus(message); },
    }, settings.speed);
  }

  async function submit(type: 'save' | 'test') {
    setStatus('');
    setError(false);
    setBusy(true);
    player.current?.stop();
    previewState(false);
    const form = {
      ...settings, baseUrl: settings.baseUrl.trim(), model: settings.model.trim(), apiKey: settings.apiKey.trim(),
    };
    try {
      if (!form.apiKey || !form.model) throw new Error('请填写 API 密钥和摘要模型。');
      const origins = [originPattern(summaryEndpoint(form.baseUrl))];
      if (!await chrome.permissions.request({ origins })) throw new Error('未授权服务地址，操作未完成。');
      const result = await chrome.runtime.sendMessage({ type, settings: form });
      if (!result.ok) throw new Error(result.error);
      setStatus(type === 'save' ? '设置已保存' : '摘要服务连接成功');
    } catch (error) {
      setError(true);
      setStatus(error instanceof Error ? error.message : '操作失败，请稍后再试。');
    } finally { setBusy(false); }
  }

  return <main>
    <header><span className="mark" aria-hidden="true"><i /><i /><i /></span><h1>语音简报设置</h1></header>
    <form onSubmit={event => { event.preventDefault(); void submit('save'); }}>
      <div className="settings-scroll">
        <fieldset disabled={!ready || busy}>
          <section className="group">
            <label>播放方式
              <select value={settings.automatic ? 'auto' : 'manual'} onChange={e => field('automatic', e.target.value === 'auto')}>
                <option value="auto">新回复自动播报</option><option value="manual">逐轮点播</option>
              </select>
            </label>
            <p>{settings.automatic ? '保存后，新回复将发送给摘要服务。生成的总结会保存在本机，供会话内回看。' : '点播时，所选回复的正文将发给摘要服务。'}</p>
          </section>
          <section className="group">
            <h2>摘要服务</h2>
            <label>HTTPS API 地址<input value={settings.baseUrl} onChange={e => field('baseUrl', e.target.value)} /></label>
            <label>摘要模型<input value={settings.model} onChange={e => field('model', e.target.value)} /></label>
            <label>API 密钥<input type="password" autoComplete="off" value={settings.apiKey} onChange={e => field('apiKey', e.target.value)} /></label>
            <div className="actions">
              <button type="button" onClick={() => void submit('test')}>测试连接</button>
              <button type="button" title="试听浏览器中文语音" onClick={listen}>试听</button>
            </div>
          </section>
        </fieldset>
      </div>
      <footer><button type="submit" className="primary" disabled={!ready || busy}>保存设置</button></footer>
      <p role={error ? 'alert' : 'status'}>{busy ? '正在处理…' : status}</p>
    </form>
  </main>;
}

createRoot(document.getElementById('settings')!).render(<Panel />);
