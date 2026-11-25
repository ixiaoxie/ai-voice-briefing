import { playbackSpeeds, type PlaybackSpeed } from '../services/protocol';

export function SpeedSelect({ speed, change }: { speed: PlaybackSpeed; change: (speed: PlaybackSpeed) => void }) {
  return <select aria-label="播放速度" value={speed} onChange={event => change(Number(event.target.value) as PlaybackSpeed)}>
    {playbackSpeeds.map(value => <option key={value} value={value}>{value.toFixed(1)}×</option>)}
  </select>;
}
