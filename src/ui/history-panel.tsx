import { useState } from 'react';
import type { SavedSummary } from '../services/protocol';
import { summaryTitle } from '../services/summary-title';
import { PlaybackIcon } from './playback-icon';

const savedTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function HistoryPanel({ records, activeId, action, settings, play, remove, clear }: {
  records: SavedSummary[];
  activeId?: string;
  action?: string;
  settings: () => void;
  play: (item: SavedSummary) => void;
  remove: (id: string) => void;
  clear: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const counts = new Map<string, number>();
  const versions = records.map(item => {
    const version = (counts.get(item.turnId) ?? 0) + 1;
    counts.set(item.turnId, version);
    return { item, version };
  });
  return <section className="history" aria-label="本会话总结">
    <header><strong>本会话总结</strong>
      <div className="header-actions">
        {!!records.length && <button type="button" onClick={() => setConfirm(true)}>清空本会话</button>}
        <button className="settings-button" type="button" aria-label="语音简报设置" title="语音简报设置" onClick={settings}>⚙</button>
      </div>
    </header>
    {confirm && <div className="confirm">
      <p>删除本会话的全部总结？</p>
      <button type="button" onClick={() => setConfirm(false)}>取消</button>
      <button type="button" onClick={() => { setConfirm(false); clear(); }}>确认清空</button>
    </div>}
    {!records.length && <p className="empty">生成简报后，可以在这里按标题回看。</p>}
    <ul tabIndex={records.length ? 0 : undefined} aria-label="总结列表">
      {versions.map(({ item, version }) => {
        const playAction = activeId === item.id && action ? action : '播放';
        return <li key={item.id} className={activeId === item.id ? 'current' : ''}>
          <details>
            <summary>
              <span className="record-title">{summaryTitle(item.text, item.title)}
                {(counts.get(item.turnId) ?? 0) > 1 && <span className="version">版本 {version}</span>}
              </span>
              <time dateTime={new Date(item.savedAt).toISOString()}>{savedTime.format(item.savedAt)}</time>
            </summary>
            <p>{item.text}</p>
          </details>
          <div className="row-tools">
            <button className="record-play" type="button" aria-label={playAction} title={playAction}
              onClick={() => play(item)}><PlaybackIcon action={playAction} /></button>
            <button type="button" onClick={() => remove(item.id)}>删除</button>
          </div>
        </li>;
      })}
    </ul>
  </section>;
}
