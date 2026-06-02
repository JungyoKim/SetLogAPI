/**
 * Realtime WebSocket channel for setlog (`qq0` in the app).
 *
 *  - URL:        wss://xxjbti8645.execute-api.us-east-1.amazonaws.com/production/
 *  - Auth:       `jwt-key: <token>` request header on the handshake.
 *  - Outgoing:   JSON frames `{ "action": <string>, "data": <object> }`.
 *  - Keepalive:  the app uses a 90s ping interval.
 *
 * Outgoing actions observed in the app:
 *   typing, sendReaction, markRead, markSaved, readBy, savedBy,
 *   updateReadTimestamp, clear, deleteMessage.
 *
 * Incoming frames are passed through verbatim via the "message" event; the app
 * routes them by an "action"/payload shape (e.g. new messages, receipts).
 */
import { EventEmitter } from "node:events";
import WebSocket from "ws";

export const SOCKET_URL =
  "wss://xxjbti8645.execute-api.us-east-1.amazonaws.com/production/";

export interface SocketOptions {
  token: string;
  url?: string;
  /** Keepalive ping interval in ms (app default 90s). */
  pingIntervalMs?: number;
  /** Auto-reconnect with exponential backoff (app behaviour). Default true. */
  autoReconnect?: boolean;
}

export type SocketEvents = {
  open: [];
  close: [code: number, reason: string];
  error: [err: Error];
  /** Any parsed JSON frame from the server. */
  message: [frame: Record<string, unknown>];
  /** Raw text frame (when JSON parsing fails). */
  raw: [data: string];
};

/**
 * Minimal realtime client. Queues outgoing frames until connected and
 * reconnects with capped exponential backoff, mirroring the app's `qq0`.
 */
export class SetlogSocket extends EventEmitter {
  private ws?: WebSocket;
  private readonly url: string;
  private token: string;
  private readonly pingIntervalMs: number;
  private readonly autoReconnect: boolean;
  private pingTimer?: ReturnType<typeof setInterval>;
  private attempt = 0;
  private closedByUser = false;
  private readonly queue: string[] = [];

  constructor(opts: SocketOptions) {
    super();
    this.token = opts.token;
    this.url = opts.url ?? SOCKET_URL;
    this.pingIntervalMs = opts.pingIntervalMs ?? 90_000;
    this.autoReconnect = opts.autoReconnect ?? true;
  }

  /** Update the auth token (used on the next (re)connect). */
  setToken(token: string): void {
    this.token = token;
  }

  connect(): void {
    this.closedByUser = false;
    this.openSocket();
  }

  private openSocket(): void {
    if (!this.token || this.token.trim() === "") {
      throw new Error("missing auth token for websocket connection");
    }
    const ws = new WebSocket(this.url, { headers: { "jwt-key": this.token } });
    this.ws = ws;

    ws.on("open", () => {
      this.attempt = 0;
      this.flushQueue();
      this.startPing();
      this.emit("open");
    });
    ws.on("message", (data) => {
      const text = data.toString();
      try {
        this.emit("message", JSON.parse(text));
      } catch {
        this.emit("raw", text);
      }
    });
    ws.on("error", (err) => this.emit("error", err as Error));
    ws.on("close", (code, reasonBuf) => {
      this.stopPing();
      this.emit("close", code, reasonBuf?.toString() ?? "");
      if (!this.closedByUser && this.autoReconnect) this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    // 1s..60s exponential backoff, capped at attempt 5 (matches `pq0`).
    const capped = Math.min(this.attempt, 5);
    const delay = Math.min(60_000, 1000 * 2 ** capped);
    this.attempt += 1;
    setTimeout(() => {
      if (!this.closedByUser) this.openSocket();
    }, delay);
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.ping();
    }, this.pingIntervalMs);
  }
  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = undefined;
  }

  private flushQueue(): void {
    while (this.queue.length && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(this.queue.shift()!);
    }
  }

  /** Send `{ action, data }`. Queued until connected. */
  send(action: string, data: Record<string, unknown> = {}): void {
    const frame = JSON.stringify({ action, data });
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(frame);
    else this.queue.push(frame);
  }

  close(): void {
    this.closedByUser = true;
    this.stopPing();
    this.ws?.close();
  }
}

export interface SetlogSocket {
  on<E extends keyof SocketEvents>(
    event: E,
    listener: (...args: SocketEvents[E]) => void,
  ): this;
  emit<E extends keyof SocketEvents>(
    event: E,
    ...args: SocketEvents[E]
  ): boolean;
}
