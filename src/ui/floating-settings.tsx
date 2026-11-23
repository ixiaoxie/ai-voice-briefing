import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { playbackSpeeds, type PlaybackSpeed, type SavedSummary } from '../services/protocol';
import { HistoryPanel } from './history-panel';
import { positionPlayer } from './floating-position';
import { PlaybackIcon } from './playback-icon';
import playerStyles from './floating-player.css?inline';

export interface PlayerView {
  sessionId: string;
  speed: PlaybackSpeed;
  title?: string;
  action?: string;
  activeId?: string;
  message?: string;
  records: SavedSummary[];
}

interface Actions {
  preview: (playing: boolean) => void;
  toggle: () => void;
  speed: (speed: PlaybackSpeed) => void;
  play: (item: SavedSummary) => void;
  remove: (id: string) => void;
  clear: () => void;
}

function FloatingPlayer({ state, actions, settings, settingsOpen, grip }: {
  state: PlayerView; actions: Actions; settings: () => void; settingsOpen: boolean;
  grip: ReturnType<typeof positionPlayer>;
}) {
  const [expanded, setExpanded] = useState(false);
  const showHistory = expanded && !settingsOpen;
  const historyLabel = showHistory ? '收起本会话总结' : '展开本会话总结';
  return <section className="player" aria-label="语音简报播放器">
    <div className="dock">
      <button className="grip" type="button" aria-label="移动播放器" title="拖动或用方向键移动，Home 恢复位置" {...grip}>
        <span aria-hidden="true" />
      </button>
      <div className="controls">
        {state.action && <button className="control main" type="button" onClick={actions.toggle}
          aria-label={state.action} title={state.title ? state.action + ' · ' + state.title : state.action}><PlaybackIcon action={state.action} /></button>}
        <select aria-label="播放速度" value={state.speed} onChange={event => actions.speed(Number(event.target.value) as PlaybackSpeed)}>
          {playbackSpeeds.map(speed => <option key={speed} value={speed}>{speed.toFixed(1)}×</option>)}
        </select>
        <button className="control archive-toggle" type="button" aria-label={historyLabel}
          data-notice={Boolean(state.message) && !showHistory} aria-description={!showHistory ? state.message : undefined}
          aria-expanded={showHistory} title={!showHistory && state.message ? state.message : historyLabel} onClick={() => {
            if (settingsOpen) { settings(); setExpanded(true); } else setExpanded(!expanded);
          }}><span aria-hidden="true">{showHistory ? '›' : '≡'}</span></button>
        <button className="control" type="button" aria-label="语音简报设置" aria-expanded={settingsOpen} title="语音简报设置" onClick={settings}>
          <span aria-hidden="true">⚙</span>
        </button>
      </div>
    </div>
    {showHistory && <div className="archive">
      <HistoryPanel key={state.sessionId} records={state.records} activeId={state.activeId} action={state.action}
        play={actions.play} remove={actions.remove} clear={actions.clear} />
      {state.message && <p className="notice" role="status">{state.message}</p>}
    </div>}
  </section>;
}

export function mountSettings(actions: Actions) {
  const host = document.createElement('ai-voice-briefing-settings');
  const shadow = host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(playerStyles);
  shadow.adoptedStyleSheets = [sheet];
  const mount = document.createElement('div');
  shadow.append(mount);
  const root = createRoot(mount);
  document.body.append(host);
  const grip = positionPlayer(host);
  let frame: HTMLIFrameElement | undefined;
  let state: PlayerView = { sessionId: '', speed: 1, records: [] };
  const render = () => root.render(<FloatingPlayer state={state} actions={actions} settings={toggle} settingsOpen={Boolean(frame)} grip={grip} />);
  function toggle() {
    if (frame) {
      frame.remove();
      frame = undefined;
      actions.preview(false);
    } else {
      frame = document.createElement('iframe');
      frame.title = '语音简报设置';
      frame.src = chrome.runtime.getURL('settings.html');
      frame.allow = 'autoplay';
      shadow.append(frame);
    }
    render();
  }
  host.addEventListener('keydown', event => { if (frame && event.key === 'Escape') toggle(); });
  const extensionOrigin = chrome.runtime.getURL('').replace(/\/$/, '');
  window.addEventListener('message', event => {
    if (frame && event.source === frame.contentWindow && event.origin === extensionOrigin &&
        event.data?.type === 'briefing-preview' && typeof event.data.playing === 'boolean') {
      actions.preview(event.data.playing);
    }
  });
  render();
  return { update(next: PlayerView) { state = next; render(); } };
}
