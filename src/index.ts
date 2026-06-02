/**
 * Unofficial setlog API client (reverse-engineered from setlog_1.0).
 *
 * @example
 *   const client = new SetlogClient();
 *   const { user } = await client.auth.loginWithGoogle({ idToken, googleUserId, nonce });
 *   // client is now authenticated (jwt-key header set from user.token)
 *   const me = await client.user.getProfile();
 */
import { SetlogHttp, type SetlogClientOptions } from "./http.js";
import { AuthApi } from "./auth.js";
import { UserApi } from "./user.js";
import { ChatApi } from "./chat.js";
import { CollectionsApi } from "./collections.js";
import { MediaApi } from "./media.js";
import { KeyTransferApi } from "./keytransfer.js";
import { SetlogSocket } from "./socket.js";
import type { IdentityKeyPair } from "./crypto.js";

export class SetlogClient {
  readonly http: SetlogHttp;
  readonly auth: AuthApi;
  readonly user: UserApi;
  readonly chat: ChatApi;
  readonly collections: CollectionsApi;
  readonly media: MediaApi;
  readonly keyTransfer: KeyTransferApi;
  private _socket?: SetlogSocket;

  constructor(opts: SetlogClientOptions = {}) {
    this.http = new SetlogHttp(opts);
    this.auth = new AuthApi(this.http);
    this.user = new UserApi(this.http);
    this.chat = new ChatApi(this.http);
    this.collections = new CollectionsApi(this.http);
    this.media = new MediaApi(this.http, { fetch: opts.fetch });
    this.keyTransfer = new KeyTransferApi(this.http);
    // wire media into chat for high-level send/decrypt helpers
    this.chat.media = this.media;
  }

  /**
   * Provide your X25519 identity key (+ your userId) so the chat E2E helpers
   * (`sendText`, `sendMedia`, `decryptText`, `decryptMediaMessage`) can work.
   */
  useIdentity(identity: IdentityKeyPair, userId: string): this {
    this.chat.e2e = { identity, userId };
    return this;
  }

  /**
   * Create (once) and return the realtime WebSocket channel, wiring it into the
   * chat API so receipts/reactions/typing flow over it. Requires a token.
   */
  socket(opts: { autoReconnect?: boolean; pingIntervalMs?: number } = {}): SetlogSocket {
    if (!this.http.token) {
      throw new Error("Log in first; the socket needs an auth token.");
    }
    if (!this._socket) {
      this._socket = new SetlogSocket({ token: this.http.token, ...opts });
      this.chat.socket = this._socket;
    } else {
      this._socket.setToken(this.http.token);
    }
    return this._socket;
  }

  /** Current auth token (`jwt-key`), if logged in. */
  get token(): string | undefined {
    return this.http.token;
  }
  /** Set/clear the auth token manually (e.g. restore a saved session). */
  set token(value: string | undefined) {
    this.http.token = value;
  }
}

export * from "./http.js";
export * from "./types.js";
export * from "./auth.js";
export * from "./user.js";
export * from "./chat.js";
export * from "./collections.js";
export * from "./media.js";
export * from "./keytransfer.js";
export * from "./socket.js";
export * from "./crypto.js";
