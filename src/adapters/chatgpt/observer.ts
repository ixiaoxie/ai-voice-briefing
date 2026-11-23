import { ChatGPTMessages, containingAssistant, turnSelector } from './messages';
import { ChatGPTSession } from './session';

const stableMs = 1200;
export type { Reply } from './messages';

function isExtensionNode(node: Node) {
  return node instanceof HTMLElement && node.localName === 'ai-voice-briefing';
}

export class ChatGPTObserver {
  readonly messages = new ChatGPTMessages();
  readonly session = new ChatGPTSession();
  private readonly versions = new WeakMap<HTMLElement, { id: string; since: number; revision: number; busy: boolean }>();
  private revision = 0;
  private conversationExpectedUntil = 0;

  expectNewConversation() {
    if (!/\/c\/[\w-]+\/?$/.test(location.pathname)) this.conversationExpectedUntil = performance.now() + 30_000;
  }
  private timer = 0;
  private pending = false;
  private href = location.href;
  private observer = new MutationObserver((records) => {
    if (this.process(records)) this.schedule();
  });

  constructor(private readonly refresh: () => void) {}

  start() {
    this.observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        'aria-busy', 'aria-hidden', 'aria-label', 'class', 'data-is-streaming',
        'data-message-author-role', 'data-message-id', 'data-testid', 'data-turn',
        'data-turn-id', 'data-chatgpt-selection-message-id', 'hidden', 'style',
        'data-turn-key', 'data-content-search-unit-key', 'data-chatgpt-search-message-ids',
      ],
    });
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    navigation?.addEventListener('currententrychange', (event) => {
      this.navigate((event as Event & { navigationType?: string }).navigationType);
    });
    window.addEventListener('popstate', () => this.navigate('traverse'));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.refresh();
    });
    window.setInterval(() => this.navigate(), 200);
    this.refresh();
  }

  private navigate(type?: string) {
    if (location.href === this.href) return;
    this.href = location.href;
    this.navigationType = type;
    this.refresh();
  }

  private navigationType?: string;

  private schedule() {
    if (this.pending) return;
    this.pending = true;
    // A hidden ChatGPT tab can pause animation frames while a reply still changes.
    queueMicrotask(() => {
      this.pending = false;
      this.refresh();
    });
  }

  private process(records: MutationRecord[]) {
    let changed = false;
    for (const record of records) {
      const target = record.target instanceof HTMLElement ? record.target : record.target.parentElement;
      if (!target || isExtensionNode(target)) continue;
      if (record.type === 'childList') {
        const nodes = [...record.addedNodes, ...record.removedNodes];
        if (nodes.length && nodes.every(isExtensionNode)) continue;
      }
      const message = containingAssistant(target);
      if (message) {
        const version = this.versions.get(message);
        if (version && (record.type !== 'attributes' ||
            ['data-message-id', 'data-chatgpt-selection-message-id', 'hidden', 'aria-hidden'].includes(record.attributeName || ''))) {
          version.since = performance.now();
          version.revision = ++this.revision;
        }
      }
      if (message || target.closest('main, form') || target.querySelector('main, ' + turnSelector) ||
          target.matches('[data-testid="stop-button"]') || record.type === 'childList' ||
          (record.attributeName === 'aria-label' && target instanceof HTMLButtonElement)) {
        changed = true;
      }
    }
    return changed;
  }

  snapshot() {
    this.process(this.observer.takeRecords());
    const { users, replies, messages, stopping } = this.messages.inspect();
    const freshConversation = this.conversationExpectedUntil > performance.now() &&
      (this.navigationType === 'push' || this.navigationType === 'replace');
    const session = this.session.update(new URL(location.href), users, messages, this.navigationType, freshConversation);
    if (freshConversation) this.conversationExpectedUntil = 0;
    this.navigationType = undefined;
    this.href = location.href;
    const now = performance.now();
    let next = Infinity;
    const ready = [];
    if (!session.blocked) {
      for (const reply of replies) {
        let version = this.versions.get(reply.message);
        if (!version || version.id !== reply.assistantMessageId) {
          version = { id: reply.assistantMessageId, since: now, revision: ++this.revision, busy: reply.busy };
          this.versions.set(reply.message, version);
        }
        if (version.busy !== reply.busy) {
          version.since = now;
          version.busy = reply.busy;
        }
        if (reply.busy || reply.message.matches(':empty') || !reply.message.getBoundingClientRect().height) continue;
        const remaining = stableMs - (now - version.since);
        if (remaining > 0) next = Math.min(next, remaining);
        else ready.push({ ...reply, revision: version.revision });
      }
    }
    clearTimeout(this.timer);
    if (Number.isFinite(next)) this.timer = window.setTimeout(this.refresh, Math.ceil(next));
    const latestUserNode = users.at(-1);
    return {
      sessionId: this.session.id, promoted: session.promoted, freshConversation, blocked: session.blocked,
      replies: ready, observed: session.blocked ? [] : replies,
      latestUserNode, latestUser: latestUserNode && this.messages.userKey(latestUserNode),
      users: users.map(user => this.messages.userKey(user)), stopping,
    };
  }
}
