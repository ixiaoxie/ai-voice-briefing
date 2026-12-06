import type { PlaybackSpeed } from '../services/protocol';

export function localChineseVoice() {
  return window.speechSynthesis?.getVoices().find(voice => voice.localService && /^zh[-_](CN|Hans)([-_]|$)/i.test(voice.lang))
    ?? window.speechSynthesis?.getVoices().find(voice => voice.localService && /^zh([_-]|$)/i.test(voice.lang));
}

export interface PlaybackProgress {
  elapsed: number;
  duration: number;
  fraction: number;
}

export interface Player {
  pause(): void;
  resume(): void;
  stop(): void;
  progress?(): PlaybackProgress;
  seek?(fraction: number): void;
  setSpeed?(speed: PlaybackSpeed): void;
}

interface Events {
  start(): void;
  end(): void;
  blocked(): void;
  error(message: string): void;
}

export function playBriefing(text: string, events: Events, speed: PlaybackSpeed = 1, position = 0): Player {
  let closed = false;
  let timer = 0;
  let dispose = () => {};
  let paused = false;
  const close = () => {
    if (closed) return false;
    closed = true;
    clearTimeout(timer);
    dispose();
    return true;
  };
  const start = () => {
    clearTimeout(timer);
    if (!closed && !paused) events.start();
  };
  const end = () => { if (close()) events.end(); };
  const blocked = () => { if (close()) events.blocked(); };
  const fail = (message: string) => { if (close()) events.error(message); };
  const unavailable = () => {
    queueMicrotask(() => fail('没有可用的浏览器中文语音。请安装系统中文语音后重试。'));
    return { pause() {}, resume() {}, stop: close };
  };

  const voice = localChineseVoice();
  if (!voice) return unavailable();
  const synth = window.speechSynthesis;
  const chunks = speechChunks(text);
  let index = 0;
  const weights = chunks.map(chunk => Array.from(chunk).length / 4);
  const remaining = new Array<number>(weights.length + 1);
  remaining[weights.length] = 0;
  for (let i = weights.length - 1; i >= 0; i--) remaining[i] = remaining[i + 1] + weights[i];
  let offset = 0;
  let elapsed = 0;
  let segmentElapsed = 0;
  let segmentStart: number | undefined;
  const segmentTime = () => segmentElapsed + (segmentStart === undefined ? 0 : (performance.now() - segmentStart) / 1000);
  const freeze = () => { segmentElapsed = segmentTime(); segmentStart = undefined; };
  let started = false;
  let rate = speed;
  let segmentRate = rate;
  let current: SpeechSynthesisUtterance | undefined;
  const detach = () => {
    if (!current) return false;
    current.onstart = current.onend = current.onerror = null;
    current = undefined;
    clearTimeout(timer);
    return true;
  };
  dispose = () => {
    if (detach()) synth.cancel();
    if (paused) synth.resume();
  };
  const speak = () => {
    if (closed || paused) return;
    if (index >= chunks.length) { end(); return; }
    const text = offset ? Array.from(chunks[index]).slice(offset).join('') : chunks[index];
    const utterance = new SpeechSynthesisUtterance(text);
    current = utterance;
    segmentRate = rate;
    utterance.rate = rate;
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.onstart = () => {
      if (current !== utterance) return;
      started = true;
      if (!paused) segmentStart = performance.now();
      start();
    };
    utterance.onend = () => {
      if (current !== utterance) return;
      elapsed += segmentTime();
      segmentElapsed = 0;
      segmentStart = undefined;
      started = false;
      detach();
      index++;
      offset = 0;
      speak();
    };
    utterance.onerror = event => {
      if (current !== utterance) return;
      if (event.error === 'not-allowed') blocked();
      else fail('浏览器语音播放失败。请重试。');
    };
    timer = window.setTimeout(blocked, 4500);
    synth.speak(utterance);
  };
  function locate(fraction: number) {
    const target = Math.floor(remaining[0] * 4 * fraction) / 4;
    index = 0;
    while (index < chunks.length && target >= remaining[0] - remaining[index + 1]) index++;
    offset = Math.round((target - (remaining[0] - remaining[index])) * 4);
    elapsed = target / rate;
    segmentRate = rate;
    segmentElapsed = 0;
    segmentStart = undefined;
    started = false;
  }
  if (position) locate(position);
  // Let the controller attach the player before handling a seek to the end.
  if (position === 1) queueMicrotask(speak);
  else speak();
  return {
    pause() { freeze(); paused = true; if (current) { clearTimeout(timer); synth.pause(); } },
    resume() {
      paused = false;
      if (started) segmentStart = performance.now();
      // cancel() leaves the synthesis engine paused even after dropping its utterance.
      synth.resume();
      if (!current) speak();
    },
    setSpeed(next) {
      // The engine fixes the rate when it starts an utterance.
      // Let it finish so a rate change never rewinds the spoken text.
      rate = next;
    },
    seek(fraction) {
      if (closed) return;
      if (detach()) synth.cancel();
      locate(fraction);
      if (index === chunks.length) end();
      else speak();
    },
    progress() {
      if (index >= chunks.length) return { elapsed, duration: elapsed, fraction: 1 };
      const spoken = segmentTime();
      const left = Math.max(.25, (weights[index] - offset / 4) / (current ? segmentRate : rate) - spoken);
      const played = elapsed + spoken;
      const duration = played + left + remaining[index + 1] / rate;
      return { elapsed: played, duration, fraction: played / duration };
    },
    stop: close,
  };
}

function speechChunks(text: string): string[] {
  const sentences = text.match(/[^。！？!?；;，\n]+[。！？!?；;，]*|[。！？!?；;，]+/gu) ?? [];
  return sentences.flatMap(sentence => {
    const chars = Array.from(sentence.trim());
    const chunks = [];
    while (chars.length > 40) {
      let softBreak = 39;
      while (softBreak >= 22 && !/[，、,：:\s]/u.test(chars[softBreak])) softBreak--;
      chunks.push(chars.splice(0, softBreak >= 22 ? softBreak + 1 : 40).join(''));
    }
    if (chars.length) chunks.push(chars.join(''));
    return chunks;
  });
}
