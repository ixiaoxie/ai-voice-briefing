import { ChatGPTObserver } from '../adapters/chatgpt/observer';
import { playBriefing, type PlaybackProgress, type Player } from './player';
import { createCard, type CardState } from '../ui/briefing-card';
import { mountSettings } from '../ui/floating-settings';
import { isPlaybackSpeed, type PlaybackSpeed, type SavedSummary, type Summary } from '../services/protocol';

import { summaryTitle } from '../services/summary-title';

type ReadyReply = ReturnType<ChatGPTObserver['snapshot']>['replies'][number];
const keyOf = (reply: Pick<ReadyReply, "turnId" | "assistantMessageId">) => JSON.stringify([reply.turnId, reply.assistantMessageId]);

interface Entry {
  reply: ReadyReply;
  view: ReturnType<typeof createCard>;
}

interface Job extends CardState {
  key: string;
  source?: string;
  summary?: Summary;
  request?: string;
  archiveId?: string;
  completed?: PlaybackProgress;
  startAt?: number;
  archivedReply?: { key: string; revision: number };
  saveError?: string;
}

export class CaptureController {
  private readonly adapter = new ChatGPTObserver(() => this.refresh());
  private readonly cards = new Map<HTMLElement, Entry>();
  private readonly jobs = new Map<string, Job>();
  private readonly knownUsers = new Set<string>();
  private readonly knownAnswers = new Set<string>();
  private readonly liveUsers = new Set<string>();
  private readonly liveAnswers = new Set<string>();
  private readonly automaticAttempts = new Set<string>();
  private queue: Job[] = [];
  private active?: { job: Job; player?: Player };
  private sessionId = '';
  private initialized = false;
  private wasStopping = false;
  private generationSeen = false;
  private previewPlaying = false;
  private speed: PlaybackSpeed = 1;
  private submittedUntil = 0;
  private configured = false;
  private automatic = false;
  private statusRevision = 0;
  private readonly stored = new Map<string, SavedSummary>();
  private readonly local = new Map<string, SavedSummary>();
  private readonly saving = new Set<SavedSummary>();
  private archiveRevision = 0;
  private selectionRevision = 0;
  private last?: Job;
  private notice?: string;
  private speedWrites = Promise.resolve();
  private speedRevision = 0;
  private speedPending = false;
  private panel?: ReturnType<typeof mountSettings>;

  start() {
    window.speechSynthesis?.getVoices();
    this.panel = mountSettings({
      preview: playing => {
        this.previewPlaying = playing;
        if (playing) this.cancelPlayback();
        else queueMicrotask(() => this.drive());
      },
      toggle: () => this.togglePlayer(),
      speed: speed => this.setSpeed(speed),
      play: item => void this.playSaved(item),
      remove: id => void this.removeHistory(id),
      clear: () => void this.removeHistory(),
    });
    chrome.runtime.onMessage.addListener((request, sender) => {
      if (sender.id !== chrome.runtime.id) return;
      if (request.type === 'settings-changed') void this.loadStatus();
      if (request.type === 'history-changed') void this.loadArchive();
    });
    document.addEventListener('click', event => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      const button = event.target.closest('button');
      if (button?.matches('[data-testid="send-button"], [aria-label="发送"], [aria-label="Send message"]')) this.noteSubmission();
    }, true);
    document.addEventListener('keydown', event => {
      if (event.isTrusted && event.key === 'Enter' && !event.shiftKey && !event.isComposing &&
          event.target instanceof Element && event.target.closest('#prompt-textarea, [role="textbox"][contenteditable]')) this.noteSubmission();
    }, true);
    window.addEventListener('pagehide', () => this.resetJobs());
    window.addEventListener('pageshow', event => { if (event.persisted) this.refresh(); });
    this.adapter.start();
    void this.loadStatus();
  }

  private noteSubmission() {
    this.submittedUntil = performance.now() + 30_000;
    this.adapter.expectNewConversation();
  }

  private async loadStatus() {
    const revision = ++this.statusRevision;
    const canApplySpeed = !this.speedPending;
    const speedRevision = this.speedRevision;
    try {
      const response = await chrome.runtime.sendMessage({ type: 'status' });
      if (revision !== this.statusRevision || !response.ok) return;
      this.configured = Boolean(response.configured);
      this.automatic = Boolean(response.automatic);
      if (canApplySpeed && speedRevision === this.speedRevision && isPlaybackSpeed(response.speed)) {
        this.speed = response.speed;
        this.active?.player?.setSpeed?.(this.speed);
      }
      this.renderPlayer();
    } catch { /* A reloaded extension requires refreshing the tab. */ }
  }

  private refresh() {
    const snapshot = this.adapter.snapshot();
    if (this.sessionId !== snapshot.sessionId) {
      if (!snapshot.promoted) {
        for (const { view } of this.cards.values()) view.remove();
        this.cards.clear();
        this.stored.clear();
        this.local.clear();
        this.notice = undefined;
        this.resetJobs();
        this.initialized = false;
        this.knownUsers.clear();
        this.knownAnswers.clear();
        this.liveUsers.clear();
        this.liveAnswers.clear();
        this.automaticAttempts.clear();
        this.wasStopping = false;
        this.generationSeen = false;
        if (!snapshot.freshConversation) this.submittedUntil = 0;
      }
      this.sessionId = snapshot.sessionId;
      this.renderPlayer();
      void this.loadArchive();
      if (snapshot.promoted) for (const item of this.local.values()) void this.persist(item);
    }

    if (snapshot.blocked) return;
    const latest = snapshot.observed.at(-1);
    const user = snapshot.latestUser;
    const submitting = this.submittedUntil > performance.now();
    const newUser = user && !this.knownUsers.has(user);
    const newAnswer = latest && !this.knownAnswers.has(keyOf(latest));
    const started = this.initialized && this.knownUsers.size > 0 && snapshot.stopping && !this.wasStopping;
    if (started) this.generationSeen = true;
    if (user && (this.initialized || snapshot.freshConversation)) {
      if (newUser && (started || submitting)) {
        this.liveUsers.add(user);
        this.submittedUntil = 0;
      }
      if (latest && newAnswer && latest.user === snapshot.latestUserNode &&
          (submitting || (this.generationSeen && !newUser) || this.liveUsers.has(user))) {
        this.liveAnswers.add(keyOf(latest));
      }
    }
    for (const id of snapshot.users) this.knownUsers.add(id);
    for (const reply of snapshot.observed) this.knownAnswers.add(keyOf(reply));
    this.initialized = true;
    this.wasStopping = snapshot.stopping;
    if (!snapshot.stopping) this.generationSeen = false;

    const visible = new Map(snapshot.replies.map(reply => [reply.message, reply]));
    for (const [message, entry] of this.cards) {
      const reply = visible.get(message);
      if (!reply || reply.revision !== entry.reply.revision || keyOf(reply) !== keyOf(entry.reply)) {
        entry.view.remove();
        this.cards.delete(message);
      }
    }
    for (const reply of snapshot.replies) {
      const key = keyOf(reply);
      let entry = this.cards.get(reply.message);
      if (!entry) {
        const job = this.jobs.get(key);
        if (job?.source && this.adapter.messages.extract(reply) !== job.source) this.discard(job);
        entry = { reply, view: createCard({
          select: () => this.select(reply.message),
          seek: fraction => this.seek(reply.message, fraction),
          speed: speed => this.setSpeed(speed),
          history: () => this.panel?.openHistory(),
          settings: () => this.panel?.openSettings(),
        }) };
        this.cards.set(reply.message, entry);
      }
      entry.reply = reply;
      this.adapter.messages.mountCard(reply, entry.view.host);
      this.renderCard(entry, this.active?.job ?? this.last ?? this.queue[0]);
      const userKey = this.adapter.messages.userKey(reply.user);
      const eligible = this.liveAnswers.has(key) || this.liveUsers.has(userKey);
      if (eligible && !this.automaticAttempts.has(key)) {
        this.automaticAttempts.add(key);
        this.liveUsers.delete(userKey);
        this.liveAnswers.delete(key);
        if (this.configured && this.automatic && !this.jobs.has(key)) this.enqueue(reply, false);
      }
    }
  }

  private select(message: HTMLElement) {
    ++this.selectionRevision;
    const clicked = this.cards.get(message);
    this.refresh();
    const entry = this.cards.get(message);
    if (!entry || clicked !== entry) return;
    const job = this.visibleJob(entry.reply);
    if (job && this.active?.job === job) {
      this.togglePlayer();
      return;
    }
    this.cancelPlayback();
    this.enqueue(entry.reply, true);
  }

  private seek(message: HTMLElement, fraction: number) {
    const clicked = this.cards.get(message);
    this.refresh();
    const entry = this.cards.get(message);
    if (!entry || entry !== clicked || !Number.isFinite(fraction)) return;
    const job = this.visibleJob(entry.reply);
    if (!job?.summary) return;
    const position = Math.max(0, Math.min(1, fraction));
    ++this.selectionRevision;
    if (this.active?.job === job) {
      this.active.player?.seek?.(position);
      this.renderPlayer();
    } else if (position !== 1 || job.completed?.fraction !== 1) {
      this.cancelPlayback();
      this.schedulePlayback(job, true, undefined, position);
    }
  }

  private enqueue(reply: ReadyReply, manual: boolean) {
    const key = keyOf(reply);
    const job = this.jobs.get(key) ?? { key, phase: 'idle' };
    this.jobs.set(key, job);
    this.schedulePlayback(job, manual, reply);
  }

  private schedulePlayback(job: Job, manual: boolean, reply?: ReadyReply, startAt?: number) {
    job.startAt = startAt;
    this.queue = this.queue.filter(item => item !== job);
    if (manual) { this.last = job; this.queue.unshift(job); }
    else this.queue.push(job);
    if (job.summary) this.change(job, 'queued');
    else if (!job.request) void this.generate(reply, job);
    this.drive();
  }

  private async generate(reply: ReadyReply | undefined, job: Job) {
    const id = crypto.randomUUID();
    job.request = id;
    const isCurrent = () => job.request === id && this.jobs.get(job.key) === job;
    try {
      if (!job.summary && reply) {
        this.change(job, 'generating');
        job.source = this.adapter.messages.extract(reply);
        if (!job.source) throw new Error('这条回复没有可生成总结的正文。');
        const cached = await this.findSaved(reply, job.source);
        this.refresh();
        if (!isCurrent()) return;
        if (cached) {
          job.summary = { text: cached.text, title: cached.title };
          job.archiveId = cached.id;
        } else {
          const result = await chrome.runtime.sendMessage({ type: 'generate', id, text: job.source });
          this.refresh();
          if (!isCurrent()) return;
          if (!result.ok) throw new Error(result.error);
          if (!result.summary) throw new Error('没有收到 AI 总结，请重试。');
          job.summary = result.summary;
          void this.remember(reply, job, result.summary, job.source);
        }
      }
      if (!job.summary) throw new Error('暂时没有可播放的总结。');
      this.change(job, 'queued');
    } catch (error) {
      if (job.request !== id || this.jobs.get(job.key) !== job) return;
      this.queue = this.queue.filter(item => item !== job);
      this.change(job, 'error', error instanceof Error ? error.message : '生成失败，请重试。');
    } finally {
      if (job.request === id) job.request = undefined;
      this.drive();
    }
  }

  private async findSaved(reply: ReadyReply, source: string) {
    if (!this.sessionId || this.sessionId.startsWith('temporary:')) return;
    const sessionId = this.sessionId;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'history:list' });
      if (!result.ok || result.sessionId !== sessionId || !result.history?.length) return;
      const versions = result.history.filter(item => item.turnId === reply.turnId && item.assistantId === reply.assistantMessageId);
      if (versions.length) {
        const fingerprint = await digest(source);
        return versions.find(item => item.fingerprint === fingerprint);
      }
    } catch { /* Playback remains available if local history is unavailable. */ }
  }

  private async remember(reply: ReadyReply, job: Job, summary: Summary, source: string) {
    const sessionId = this.sessionId;
    try {
      const fingerprint = await digest(source);
      if (sessionId !== this.sessionId && this.jobs.get(job.key) !== job) return;
      const { turnId, assistantMessageId: assistantId } = reply;
      const id = JSON.stringify([turnId, assistantId, fingerprint]);
      const item = { id, turnId, assistantId, fingerprint, text: summary.text,
        title: summaryTitle(summary.text, summary.title), savedAt: Date.now() };
      job.archiveId = id;
      this.local.set(id, item);
      this.renderPlayer();
      await this.persist(item);
    } catch {
      this.notice = '这条总结暂时无法保存。';
      this.renderPlayer();
    }
  }

  private async persist(item: SavedSummary) {
    const sessionId = this.sessionId;
    if (!sessionId || sessionId.startsWith('temporary:') || this.saving.has(item)) return;
    this.saving.add(item);
    try {
      const { title, text, turnId, assistantId, fingerprint } = item;
      const result = await chrome.runtime.sendMessage({
        type: 'history:save', sessionId, entry: { title, text, turnId, assistantId, fingerprint },
      });
      if (this.sessionId !== sessionId || this.local.get(item.id) !== item) return;
      if (!result.ok) throw new Error(result.error);
      ++this.archiveRevision;
      this.stored.set(item.id, item);
      this.local.delete(item.id);
      this.notice = undefined;
      this.renderPlayer();
    } catch (error) {
      if (this.sessionId !== sessionId || this.local.get(item.id) !== item) return;
      this.notice = error instanceof Error ? error.message : '总结只留在当前页面。';
      this.renderPlayer();
    } finally { this.saving.delete(item); }
  }

  private async loadArchive() {
    const sessionId = this.sessionId;
    const revision = ++this.archiveRevision;
    if (!sessionId || sessionId.startsWith('temporary:')) return;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'history:list' });
      if (this.sessionId !== sessionId || revision !== this.archiveRevision) return;
      if (!result.ok) throw new Error(result.error);
      if (result.sessionId !== sessionId) return;
      this.stored.clear();
      for (const item of result.history ?? []) this.stored.set(item.id, item);
    } catch {
      if (revision !== this.archiveRevision) return;
      this.notice = '暂时无法读取已保存总结。';
    }
    this.renderPlayer();
  }

  private async removeHistory(id?: string) {
    const sessionId = this.sessionId;
    const ids = id ? [id] : [...new Set([...this.local.keys(), ...this.stored.keys()])];
    const removed = ids.flatMap(key => {
      const item = this.local.get(key);
      this.local.delete(key);
      return item ? [item] : [];
    });
    if (sessionId.startsWith('temporary:')) { this.renderPlayer(); return; }
    try {
      const response = await chrome.runtime.sendMessage(id
        ? { type: 'history:delete', sessionId, id }
        : { type: 'history:clear', sessionId });
      if (this.sessionId !== sessionId) return;
      if (!response.ok) throw new Error(response.error);
      for (const key of ids) this.stored.delete(key);
      this.notice = undefined;
      void this.loadArchive();
    } catch (error) {
      if (sessionId !== this.sessionId) return;
      for (const item of removed) this.local.set(item.id, item);
      this.notice = error instanceof Error ? error.message : '暂时无法删除总结。';
    }
    this.renderPlayer();
  }

  private async playSaved(item: SavedSummary) {
    const revision = ++this.selectionRevision;
    const sessionId = this.sessionId;
    if (!this.stored.has(item.id) && !this.local.has(item.id)) return;
    let job = [...this.jobs.values()].find(entry => entry.archiveId === item.id);
    if (job && this.active?.job === job) { this.togglePlayer(); return; }
    const match = [...this.cards.values()].find(({ reply }) =>
      reply.turnId === item.turnId && reply.assistantMessageId === item.assistantId);
    if (!job) {
      // A saved version may be older than the reply with the same DOM IDs.
      let key = 'archive:' + item.id;
      let source: string | undefined;
      if (match) {
        const text = this.adapter.messages.extract(match.reply);
        if (await digest(text).catch(() => '') === item.fingerprint && this.cards.get(match.reply.message) === match) {
          key = keyOf(match.reply);
          source = text;
        }
      }
      if (sessionId !== this.sessionId || revision !== this.selectionRevision ||
          (!this.stored.has(item.id) && !this.local.has(item.id))) return;
      const previous = this.jobs.get(key);
      if (previous) this.discard(previous);
      job = { key, source, phase: 'idle', archiveId: item.id,
        summary: { text: item.text, title: item.title } };
      this.jobs.set(job.key, job);
    }
    if (job.key.startsWith('archive:') && match && this.cards.get(match.reply.message) === match) {
      job.archivedReply = { key: keyOf(match.reply), revision: match.reply.revision };
    }
    this.cancelPlayback();
    this.schedulePlayback(job, true);
  }

  private togglePlayer() {
    const current = this.active;
    if (current) {
      const { job, player } = current;
      if (job.phase === 'playing') {
        player?.pause();
        this.change(job, 'paused');
      } else if (job.phase === 'paused') {
        player?.resume();
        this.change(job, 'playing');
      }
    } else if (this.last?.summary) {
      this.schedulePlayback(this.last, true);
    }
  }

  private setSpeed(speed: PlaybackSpeed) {
    if (!isPlaybackSpeed(speed) || speed === this.speed) return;
    const revision = ++this.speedRevision;
    this.speedPending = true;
    this.speed = speed;
    this.active?.player?.setSpeed?.(speed);
    this.renderPlayer();
    this.speedWrites = this.speedWrites.then(async () => {
      try {
        const result = await chrome.runtime.sendMessage({ type: 'speed:set', speed });
        if (!result.ok) throw new Error(result.error);
      } catch {
        if (this.speedRevision === revision) this.notice = '当前倍速已应用，暂时无法保存。';
      } finally {
        if (this.speedRevision === revision) {
          this.speedPending = false;
          this.renderPlayer();
        }
      }
    });
  }

  private visibleJob(reply: ReadyReply) {
    const key = keyOf(reply);
    const playing = this.active?.job;
    if (playing?.archivedReply?.key === key && playing.archivedReply.revision === reply.revision) return playing;
    return this.jobs.get(key);
  }

  private renderCard({ reply, view }: Entry, selected?: Job) {
    const job = this.visibleJob(reply);
    view.render({
      ...(job ?? { phase: 'idle' }),
      turn: reply.turnIndex,
      current: Boolean(job && job === selected),
      speed: this.speed,
      progress: job ? () => this.active?.job === job ? this.active.player?.progress?.() : job.completed : undefined,
    });
  }

  private renderPlayer() {
    const job = this.active?.job ?? this.last ?? this.queue[0];
    for (const entry of this.cards.values()) this.renderCard(entry, job);
    const actions: Partial<Record<CardState['phase'], string>> = {
      playing: '暂停', paused: '继续', ready: '重播', blocked: '点击播放', queued: '立即播放',
    };
    const records = new Map([...this.stored, ...this.local]);
    this.panel?.update({
      sessionId: this.sessionId, speed: this.speed, action: job && actions[job.phase],
      title: job?.summary && summaryTitle(job.summary.text, job.summary.title),
      activeId: this.active?.job.archiveId, message: this.notice ?? job?.error ??
        (job?.phase === 'generating' ? '正在生成 AI 总结…' : undefined),
      records: [...records.values()].sort((left, right) => left.savedAt - right.savedAt),
    });
  }

  private drive() {
    const job = this.queue[0];
    if (this.previewPlaying || this.active || !job?.summary) return;
    this.queue.shift();
    const current: NonNullable<CaptureController['active']> = { job };
    this.active = current;
    this.last = job;
    job.completed = undefined;
    const startAt = job.startAt;
    job.startAt = undefined;
    this.change(job, 'starting');
    const finish = (phase: CardState['phase'], error?: string) => {
      if (this.active !== current) return;
      this.active = undefined;
      this.change(job, phase, error);
      this.drive();
    };
    try {
      current.player = playBriefing(job.summary.text, {
        start: () => { if (this.active === current) this.change(job, 'playing'); },
        end: () => {
          job.completed = current.player?.progress?.();
          finish('ready');
        },
        blocked: () => finish('blocked'),
        error: message => finish('error', message),
      }, this.speed, startAt);
    } catch { finish('error', '无法播放语音，请重试。'); }
  }

  private change(job: Job, phase: CardState['phase'], error?: string) {
    job.phase = phase;
    job.error = error;
    this.renderPlayer();
  }

  private cancelPlayback() {
    const previous = this.active;
    this.active = undefined;
    previous?.player?.stop();
    if (previous) this.change(previous.job, 'ready');
  }

  private discard(job: Job) {
    this.jobs.delete(job.key);
    if (this.last === job) this.last = undefined;
    this.queue = this.queue.filter(item => item !== job);
    if (this.active?.job === job) this.cancelPlayback();
    if (job.request) void chrome.runtime.sendMessage({ type: 'cancel', id: job.request }).catch(() => {});
    queueMicrotask(() => this.drive());
  }

  private resetJobs() {
    this.queue = [];
    for (const job of this.jobs.values()) this.discard(job);
    this.renderPlayer();
  }
}

async function digest(text: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
