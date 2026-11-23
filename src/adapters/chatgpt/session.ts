import { messageId } from './messages';

interface Anchor {
  node: HTMLElement;
  id?: string;
}

function belongsTo(node: HTMLElement, anchors: Anchor[]): boolean {
  return anchors.some((anchor) => node === anchor.node || Boolean(anchor.id && messageId(node) === anchor.id));
}

function stableId(url: URL): string | undefined {
  if (url.searchParams.get('temporary-chat') === 'true') return;
  return url.pathname.match(/(?:^|\/)c\/([\w-]+)\/?$/)?.[1];
}

export class ChatGPTSession {
  private route = '';
  private users: Anchor[] = [];
  private messages: Anchor[] = [];
  private outgoing = new Map<string, Anchor[]>();
  private stable: string | undefined;
  private temporaryChat = false;
  id = '';

  update(url: URL, users: HTMLElement[], messages: HTMLElement[], navigationType?: string, freshConversation = false) {
    const stable = stableId(url);
    const temporaryChat = url.searchParams.get('temporary-chat') === 'true';
    const route = stable ? '/c/' + stable : url.pathname + (temporaryChat ? '?temporary-chat=true' : '');
    const routeChanged = route !== this.route;
    const first = users[0];
    const oldFirst = this.users[0];
    // Only a replacement of the current entry with the same conversation can adopt captures.
    const promoted = routeChanged && (navigationType === 'replace' || freshConversation) && Boolean(stable) && !this.stable &&
      !this.temporaryChat && Boolean(first && oldFirst && belongsTo(first, [oldFirst]));
    const newTemporary = !routeChanged && !stable && oldFirst && (!first || !belongsTo(first, [oldFirst]));

    if (routeChanged || newTemporary) {
      if (!promoted) {
        if (routeChanged && this.messages.length) this.outgoing.set(this.route, this.messages);
        this.users = [];
        this.messages = [];
      }
      this.id = stable || 'temporary:' + crypto.randomUUID();
      this.route = route;
      this.stable = stable;
      this.temporaryChat = temporaryChat;
    }
    const outgoing = [...this.outgoing].flatMap(([previousRoute, anchors]) => previousRoute === route ? [] : anchors);
    if (messages.some((node) => belongsTo(node, outgoing))) return { blocked: true, promoted: false };
    if (users.length) {
      this.outgoing.clear();
      this.users = users.map((node) => ({ node, id: messageId(node) }));
      this.messages = messages.map((node) => ({ node, id: messageId(node) }));
    }
    return { blocked: false, promoted };
  }
}
