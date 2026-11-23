export function PlaybackIcon({ action }: { action: string }) {
  const icon = action === '暂停' ? 'pause' : action === '重播' ? 'replay' : 'play';
  return <span aria-hidden="true" className={'playback-icon ' + icon} />;
}
