export function PlaybackIcon({ action }: { action: string }) {
  const icon = action === '暂停' ? 'pause' : action === '重播' ? 'replay' : 'play';
  return <span aria-hidden="true" className={'playback-icon ' + icon} />;
}

export function Waveform() {
  return <span className="waveform" aria-hidden="true">
    <i /><i /><i /><i /><i />
  </span>;
}
