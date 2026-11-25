import { createRoot } from 'react-dom/client';
import type { PlaybackSpeed, SavedSummary } from '../services/protocol';
import { HistoryPanel } from './history-panel';
import { positionPlayer } from './floating-position';
import { SpeedSelect } from './playback-speed';
import { PlaybackIcon, Waveform } from './playback-icon';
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

function FloatingPlayer({ state, actions, settings, settingsOpen, showHistory, togglePanel, grip }: {
  state: PlayerView; actions: Actions; settings: () => void; settingsOpen: boolean;
  showHistory: boolean; togglePanel: () => void; grip: ReturnType<typeof positionPlayer>;
}) {
  const expanded = showHistory || settingsOpen;
  const panelLabel = expanded ? '收起本会话总结' : '展开本会话总结';
  const action = state.action ?? '播放';
  return <section className="player" aria-label="语音简报播放器">
    <div className="dock" data-playing={action === '暂停'}>
      <button className="grip" type="button" aria-label="移动播放器"
        title={[state.title, state.message, '拖动或用方向键移动，Home 恢复位置'].filter(Boolean).join(' · ')} {...grip}>
        <Waveform />
      </button>
      <button className="control main" type="button" onClick={actions.toggle} disabled={!state.action}
        aria-label={action} title={state.title ? action + ' · ' + state.title : action}><PlaybackIcon action={action} /></button>
      <SpeedSelect speed={state.speed} change={actions.speed} />
      <button className="control archive-toggle" type="button" aria-label={panelLabel}
        data-notice={Boolean(state.message) && !showHistory} aria-description={!showHistory ? state.message : undefined}
        aria-expanded={expanded} title={panelLabel} onClick={togglePanel}><span className="chevron" aria-hidden="true" /></button>
    </div>
    {showHistory && <div className="archive">
      <HistoryPanel key={state.sessionId} records={state.records} activeId={state.activeId} action={state.action}
        settings={settings} play={actions.play} remove={actions.remove} clear={actions.clear} />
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
  let expanded = false;
  const render = () => root.render(<FloatingPlayer state={state} actions={actions}
    settings={openSettings} settingsOpen={Boolean(frame)} showHistory={expanded && !frame}
    togglePanel={togglePanel} grip={grip} />);
  function closeSettings() {
    if (!frame) return;
    frame.remove();
    frame = undefined;
    actions.preview(false);
  }
  function openHistory() {
    closeSettings();
    expanded = true;
    render();
  }
  function openSettings() {
    if (frame) return;
    frame = document.createElement('iframe');
    frame.title = '语音简报设置';
    frame.src = chrome.runtime.getURL('settings.html');
    frame.allow = 'autoplay';
    shadow.append(frame);
    render();
  }
  function togglePanel() {
    if (expanded || frame) {
      closeSettings();
      expanded = false;
      render();
    } else openHistory();
  }
  host.addEventListener('keydown', event => { if (frame && event.key === 'Escape') openHistory(); });
  const extensionOrigin = chrome.runtime.getURL('').replace(/\/$/, '');
  window.addEventListener('message', event => {
    if (frame && event.source === frame.contentWindow && event.origin === extensionOrigin &&
        event.data?.type === 'briefing-preview' && typeof event.data.playing === 'boolean') {
      actions.preview(event.data.playing);
    }
  });
  render();
  return { openHistory, openSettings, update(next: PlayerView) { state = next; render(); } };
}
