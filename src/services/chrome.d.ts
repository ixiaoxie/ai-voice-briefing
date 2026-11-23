import type { Notification, PlaybackSpeed, Request, Response, SavedSummary, Settings } from './protocol';

declare global {
  const chrome: {
    runtime: {
      id: string;
      getURL(path: string): string;
      sendMessage(request: Request): Promise<Response>;
      onMessage: {
        addListener(listener: (
          request: Request | Notification,
          sender: { id?: string; url?: string; tab?: { id?: number; url?: string }; frameId?: number; documentId?: string },
          reply: (value: Response) => void,
        ) => true | void): void;
      };
    };
    permissions: {
      request(value: { origins: string[] }): Promise<boolean>;
      contains(value: { origins: string[] }): Promise<boolean>;
    };
    storage: {
      local: {
        get(key: string | string[]): Promise<{ settings?: Omit<Settings, 'speed'>; playbackSpeed?: PlaybackSpeed; summaryHistory?: Record<string, SavedSummary[]> }>;
        set(value: { settings?: Omit<Settings, 'speed'>; playbackSpeed?: PlaybackSpeed; summaryHistory?: Record<string, SavedSummary[]> }): Promise<void>;
        setAccessLevel(value: { accessLevel: 'TRUSTED_CONTEXTS' }): Promise<void>;
      };
    };
    tabs: {
      query(query: object): Promise<{ id?: number }[]>;
      sendMessage(id: number, request: Notification): Promise<unknown>;
    };
  };
}
