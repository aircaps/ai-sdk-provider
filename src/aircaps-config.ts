import type { FetchFunction, Resolvable, WebSocketConstructor } from '@ai-sdk/provider-utils';

export type AirCapsConfig = {
  provider: string;
  url: (options: { modelId: string; path: string }) => string;
  headers?: Resolvable<Record<string, string | undefined>>;
  fetch?: FetchFunction;
  /**
   * A WebSocket implementation that sends handshake headers (such as the `ws`
   * package). When set, Live-1 connects to the nearest server with the API key;
   * otherwise it connects with a short-lived client token.
   */
  webSocket?: WebSocketConstructor;
  _internal?: {
    currentDate?: () => Date;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  };
};
