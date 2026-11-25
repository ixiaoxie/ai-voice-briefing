const authorSelector = '[data-message-author-role="user"], [data-message-author-role="assistant"]';
export const turnSelector = 'article[data-turn], section[data-turn], [data-testid^="conversation-turn-"]';
const pairedTurnSelector = '[data-turn-key]';
const pairedUserSelector = '[data-content-search-unit-key$=":user"]';
const pairedAssistantSelector = '[data-content-search-unit-key$=":assistant"]';
const selectionSelector = '[data-chatgpt-selection-message-id]';
const messageSelector = [authorSelector, ':is(article, section):is([data-turn="user"], [data-turn="assistant"])',
  pairedUserSelector, pairedAssistantSelector].join(', ');
const contentSelector = '.markdown, .prose, [data-message-content]';

const feedbackSelector = '[data-testid="turn-actions"], [data-testid="good-response-turn-action-button"], [data-testid="bad-response-turn-action-button"], [data-testid="copy-turn-action-button"]';

const stopSelector = '[data-testid="stop-button"], button:is([aria-label="Stop generating"], [aria-label="Stop streaming"], [aria-label="停止生成"], [aria-label="停止"], [aria-label="Stop"])';

export interface Reply {
  turnId: string;
  turnIndex: number;
  assistantMessageId: string;
  user: HTMLElement;
  message: HTMLElement;
  container: HTMLElement;
  busy: boolean;
}

export function messageId(element: HTMLElement): string | undefined {
  return element.dataset.messageId || element.dataset.chatgptSelectionMessageId ||
    element.querySelector<HTMLElement>(selectionSelector)?.dataset.chatgptSelectionMessageId ||
    (element.matches(pairedUserSelector) ? element.closest<HTMLElement>('[data-chatgpt-search-message-ids]')
      ?.dataset.chatgptSearchMessageIds?.trim().split(/\s+/)[0] : undefined);
}

export function isVisible(element: HTMLElement): boolean {
  return element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
}

export function containingAssistant(element: HTMLElement): HTMLElement | undefined {
  const message = element.closest<HTMLElement>('[data-message-author-role="assistant"], ' + pairedAssistantSelector);
  if (message) return message;
  const container = element.closest<HTMLElement>(':is(article, section)[data-turn="assistant"]');
  if (container && !container.querySelector('[data-message-author-role="assistant"]')) return container;
}

export class ChatGPTMessages {
  private ids = new WeakMap<HTMLElement, string>();

  private nodeId(element: HTMLElement): string {
    let id = this.ids.get(element);
    if (!id) {
      id = 'dom:' + crypto.randomUUID();
      this.ids.set(element, id);
    }
    return id;
  }

  userKey(user: HTMLElement) {
    return messageId(user) || this.nodeId(user);
  }

  inspect() {
    const messages = Array.from(document.querySelectorAll<HTMLElement>('main :is(' + messageSelector + ')'))
      .filter((element) => {
        if (!isVisible(element) || element.parentElement?.closest(authorSelector)) return false;
        if (element.matches(pairedUserSelector + ', ' + pairedAssistantSelector)) {
          return Boolean(element.closest(pairedTurnSelector)) && !element.querySelector(authorSelector);
        }
        return element.matches(authorSelector) || !element.querySelector(authorSelector);
      });
    const users: HTMLElement[] = [];
    const replies: Reply[] = [];
    const stopping = Array.from(document.querySelectorAll<HTMLElement>(stopSelector)).some(isVisible);
    let user: HTMLElement | undefined;
    for (const message of messages) {
      const role = message.dataset.messageAuthorRole || message.dataset.turn ||
        (message.matches(pairedUserSelector) ? 'user' : 'assistant');
      if (role === 'user') {
        users.push(message);
        user = message;
      }
      if (role !== 'assistant' || !user) continue;
      const pairedTurn = message.closest<HTMLElement>(pairedTurnSelector);
      if (pairedTurn && !pairedTurn.contains(user)) continue;
      const container = pairedTurn || message.closest<HTMLElement>(turnSelector) || message;
      const turnId = pairedTurn?.dataset.turnKey || messageId(user) ||
        user.closest<HTMLElement>(turnSelector)?.dataset.turnId || this.nodeId(user);
      const reply = {
        turnId,
        turnIndex: users.length,
        assistantMessageId: messageId(message) || this.nodeId(message),
        user,
        message,
        container,
        busy: Boolean(message.closest('[aria-busy="true"], [data-is-streaming="true"]')) ||
          (message.matches(pairedAssistantSelector) && !message.querySelector(selectionSelector)),
      };
      if (replies.at(-1)?.user === user) replies.pop();
      replies.push(reply);
    }
    const latest = replies.at(-1);
    if (latest && latest.user === users.at(-1) && stopping) latest.busy = true;
    return { users, replies, messages, stopping };
  }

  extract(reply: Reply): string {
    if (reply.message.matches(pairedAssistantSelector)) {
      return Array.from(reply.message.querySelectorAll<HTMLElement>(selectionSelector))
        .filter(isVisible).map((element) => element.innerText.trim()).filter(Boolean).join('\n\n');
    }
    const bodies = Array.from(reply.message.querySelectorAll<HTMLElement>(contentSelector))
      .filter((element) => {
        const ancestor = element.parentElement?.closest(contentSelector);
        return isVisible(element) && !(ancestor && reply.message.contains(ancestor));
      });
    if (reply.message.matches(contentSelector)) return reply.message.innerText.trim();
    const sources = bodies.length ? bodies : [reply.message];
    return sources.map((element) => element.innerText.trim()).filter(Boolean).join('\n\n');
  }

  mountCard(reply: Reply, host: HTMLElement) {
    const feedback = reply.container.querySelector<HTMLElement>(feedbackSelector);
    if (feedback) {
      const group = feedback.closest<HTMLElement>('[role="group"], [data-testid="turn-actions"]') ?? feedback.parentElement;
      if (group && !group.contains(reply.message) && reply.container.contains(group)) {
        // Keep the player in the reply's content column even when the action bar is its sibling.
        if (!reply.message.contains(group)) {
          if (host.parentElement !== reply.message || host.nextElementSibling) reply.message.append(host);
        } else if (host.nextElementSibling !== group) group.before(host);
        return;
      }
    }
    if (host.parentElement !== reply.message || host.nextElementSibling) reply.message.append(host);
  }
}
