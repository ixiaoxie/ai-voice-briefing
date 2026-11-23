import type { PlaybackSpeed } from '../services/protocol';

export function localChineseVoice() {
  return window.speechSynthesis?.getVoices().find(voice => voice.localService && /^zh[-_](CN|Hans)([-_]|$)/i.test(voice.lang))
    ?? window.speechSynthesis?.getVoices().find(voice => voice.localService && /^zh([_-]|$)/i.test(voice.lang));
}

export interface Player {
  pause(): void;
  resume(): void;
  stop(): void;
  setSpeed?(speed: PlaybackSpeed): void;
}

interface Events {
  start(): void;
  end(): void;
  blocked(): void;
  error(message: string): void;
}

export function playBriefing(text: string, events: Events, speed: PlaybackSpeed = 1): Player {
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
  let rate = speed;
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
    const utterance = new SpeechSynthesisUtterance(chunks[index]);
    current = utterance;
    utterance.rate = rate;
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.onstart = () => { if (current === utterance) start(); };
    utterance.onend = () => {
      if (current !== utterance) return;
      detach();
      index++;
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
  speak();
  return {
    pause() { paused = true; if (current) { clearTimeout(timer); synth.pause(); } },
    resume() {
      paused = false;
      // cancel() leaves the synthesis engine paused even after dropping its utterance.
      synth.resume();
      if (!current) speak();
    },
    setSpeed(next) {
      // The engine fixes the rate when it starts an utterance.
      // Let it finish so a rate change never rewinds the spoken text.
      rate = next;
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
