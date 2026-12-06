import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import type { PlaybackProgress } from '../core/player';
import type { PlaybackSpeed, Summary } from '../services/protocol';
import { PlaybackIcon, Waveform } from './playback-icon';
import { SpeedSelect } from './playback-speed';
import cardStyles from './briefing-card.css?inline';

export type Phase = 'idle' | 'generating' | 'queued' | 'starting' | 'playing' | 'paused' | 'ready' | 'blocked' | 'error';
export interface CardState { phase: Phase; error?: string; summary?: Summary; saveError?: string; }
interface CardView extends CardState {
  current: boolean;
  speed: PlaybackSpeed;
  turn: number;
  progress?: () => PlaybackProgress | undefined;
}
interface Actions {
  select: () => void;
  seek: (fraction: number) => void;
  speed: (speed: PlaybackSpeed) => void;
  history: () => void;
  settings: () => void;
}

const sheet = new CSSStyleSheet();
sheet.replaceSync(cardStyles);

const actions: Partial<Record<Phase, string>> = {
  idle: '播放简报', ready: '重播简报', blocked: '点击播放',
  error: '重试', playing: '暂停', paused: '继续', queued: '立即播放',
};
const statuses: Record<Phase, string> = {
  idle: '待生成', generating: '正在生成 AI 总结…', queued: '等待播放', starting: '正在启动播放…',
  playing: '播放中', paused: '已暂停', ready: '已生成', blocked: '等待手动播放', error: '生成失败',
};

function clock(seconds: number) {
  const whole = Math.floor(seconds);
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
}

function Timeline({ read, phase, estimate, seek }: {
  read: CardView['progress']; phase: Phase; estimate?: number; seek?: Actions['seek'];
}) {
  const dragging = useRef(false);
  const [draft, setDraft] = useState<number>();
  const [, tick] = useState(0);
  useEffect(() => {
    if (phase !== 'playing') return;
    const timer = window.setInterval(() => tick(value => value + 1), 250);
    return () => clearInterval(timer);
  }, [phase]);
  const progress = read?.();
  const elapsed = progress?.elapsed ?? 0;
  const seconds = progress?.duration ?? estimate;
  const duration = seconds === undefined ? undefined : Math.max(1, Math.ceil(seconds));
  const position = draft ?? progress?.fraction ?? 0;
  const shownTime = draft !== undefined ? draft * (seconds ?? 0) :
    progress?.fraction === 1 ? duration ?? elapsed : elapsed;
  const total = duration === undefined ? '–:––' : clock(duration);
  return <div className="timeline" title={seek ? '拖动进度条可跳到指定位置，实时合成语音的时间为估算值' : undefined}>
    <input type="range" aria-label="语音播放进度" aria-valuetext={clock(shownTime) + ' / ' + total}
      min={0} max={100} step={1} value={Math.round(position * 100)} disabled={!seek}
      style={{ '--played': position * 100 + '%' } as CSSProperties}
      onPointerDown={event => {
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onChange={event => {
        const next = Number(event.currentTarget.value) / 100;
        if (dragging.current) setDraft(next);
        else seek?.(next);
      }}
      onPointerUp={() => {
        dragging.current = false;
        if (draft !== undefined) seek?.(draft);
        setDraft(undefined);
      }}
      onLostPointerCapture={() => { dragging.current = false; setDraft(undefined); }}
    />
    <span>{clock(shownTime)} / {total}</span>
  </div>;
}

function Card({ state, handlers }: { state: CardView; handlers: Actions }) {
  const { phase, error, summary, saveError, current, speed, turn, progress } = state;
  const action = actions[phase];
  const status = phase === 'error' && summary ? '播放失败' : statuses[phase];
  return <>
    {summary && <section className="summary" aria-label="AI 文本总结">
      <div className="summary-heading">
        <strong className="title">AI 文本总结</strong>
        {summary.title && <span>{summary.title}</span>}
      </div>
      <p className="copy">{summary.text}</p>
    </section>}
    <section className="player" aria-label="AI 语音简报" data-playing={phase === 'playing'} aria-current={current || undefined}>
      <div className="identity"><strong>AI 语音简报</strong><span title={current ? '当前播放所选回复' : undefined}>{current ? '当前回复' : '第 ' + turn + ' 轮'}</span></div>
      <button className="transport" type="button" aria-label={action ?? status} title={action ?? status} disabled={!action} onClick={handlers.select}>
        {phase === 'error' ? <span aria-hidden="true">↻</span> : <PlaybackIcon action={action ?? ''} />}
      </button>
      <Waveform />
      <Timeline read={progress} phase={phase} estimate={summary ? Array.from(summary.text).length / (4 * speed) : undefined}
        seek={summary && action ? handlers.seek : undefined} />
      <div className="tools">
        <SpeedSelect speed={speed} change={handlers.speed} />
        <button type="button" aria-label="历史记录" title="历史记录" onClick={handlers.history}><span aria-hidden="true">☷</span></button>
        <button type="button" aria-label="语音简报设置" title="语音简报设置" onClick={handlers.settings}><span aria-hidden="true">⚙</span></button>
      </div>
      <span className="status" role="status">{status}</span>
    </section>
    {error && <div role="alert">{error}</div>}
    {saveError && <div role="status">{saveError}</div>}
  </>;
}

export function createCard(handlers: Actions) {
  const host = document.createElement('ai-voice-briefing');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [sheet];
  const mount = document.createElement('div');
  shadow.append(mount);
  const root = createRoot(mount);
  return {
    host,
    render(state: CardView) { root.render(<Card state={state} handlers={handlers} />); },
    remove() { root.unmount(); host.remove(); },
  };
}
