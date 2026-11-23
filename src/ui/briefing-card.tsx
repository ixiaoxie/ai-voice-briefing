import { createRoot } from 'react-dom/client';
import type { Summary } from '../services/protocol';

export type Phase = 'idle' | 'generating' | 'queued' | 'starting' | 'playing' | 'paused' | 'ready' | 'blocked' | 'error';
export interface CardState { phase: Phase; error?: string; summary?: Summary; saveError?: string; }

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
  :host {
    display: block; margin: 9px 0; color-scheme: light dark;
    --ink: light-dark(#202e2b, #e4eeea);
    --muted: light-dark(#506660, #a8bbb5);
    --accent: light-dark(#12634f, #9be1cb);
    --line: light-dark(#d9e7e1, #374a44);
    --surface: light-dark(#f6faf8, #222c29);
    color: var(--ink); font: 14px/1.65 system-ui, sans-serif;
  }
  :host-context(html.dark) { color-scheme: dark; }
  :host-context(html.light) { color-scheme: light; }
  .row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; min-height: 32px; }
  button {
    display: inline-flex; align-items: center; gap: 8px; cursor: pointer; border-radius: 8px;
    border: 1px solid var(--line); padding: 5px 10px; color: var(--accent); background: var(--surface);
    font: 600 12px/1.6 system-ui, sans-serif; white-space: nowrap;
  }
  button:hover { background: color-mix(in srgb, var(--accent) 11%, var(--surface)); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .icon { width: 9px; height: 10px; box-sizing: border-box; }
  .icon.play { background: currentColor; clip-path: polygon(0 0, 100% 50%, 0 100%); }
  .icon.pause { border-inline: 3px solid currentColor; }
  .icon.retry { border: 1.5px solid currentColor; border-inline-end-color: transparent; border-radius: 50%; }
  .card { max-inline-size: 44rem; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 12px 15px; }
  .card .row { justify-content: space-between; }
  .title { font-size: 12px; font-weight: 650; color: var(--accent); letter-spacing: .035em; }
  .copy { margin: 7px 0 0; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; }
  .feedback { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  [role="status"] { color: var(--muted); font-size: 12px; }
  [role="alert"] { color: light-dark(#a12323, #ff9a9a); font-size: 12px; }
`);

const actions: Partial<Record<Phase, string>> = {
  idle: '播放简报', ready: '重播简报', blocked: '点击播放',
  error: '重试', playing: '暂停', paused: '继续', queued: '立即播放',
};
const statuses: Partial<Record<Phase, string>> = {
  generating: '正在生成 AI 总结…',
  starting: '正在启动播放…', queued: '等待播放',
};

function Card({ state, select }: { state: CardState; select: () => void }) {
  const { phase, error, summary, saveError } = state;
  const feedback = <div className="feedback">
    {statuses[phase] && <span role="status">{statuses[phase]}</span>}
    {actions[phase] && <button type="button" onClick={select}>
      <span aria-hidden="true" className={'icon ' + (phase === 'playing' ? 'pause' : phase === 'error' ? 'retry' : 'play')} />
      {actions[phase]}
    </button>}
  </div>;
  if (!summary) return <div className="row">{feedback}{error && <span role="alert">{error}</span>}</div>;
  return <section className="card" aria-label="AI 总结">
    <div className="row"><span className="title">{summary.title || 'AI 总结'}</span>{feedback}</div>
    <p className="copy">{summary.text}</p>
    {error && <div role="alert">{error}</div>}
    {saveError && <div role="status">{saveError}</div>}
  </section>;
}

export function createCard(select: () => void) {
  const host = document.createElement('ai-voice-briefing');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [sheet];
  const mount = document.createElement('div');
  shadow.append(mount);
  const root = createRoot(mount);
  return {
    host,
    render(state: CardState) { root.render(<Card state={{ ...state }} select={select} />); },
    remove() { root.unmount(); host.remove(); },
  };
}
