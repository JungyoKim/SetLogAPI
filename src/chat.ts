/**
 * Chat endpoints + realtime actions (`v12` / `qq0` in the app).
 *
 * Architecture
 * ------------
 *  - Conversation listing / lookup is REST (`chat/conversations`, `chat/conversation`).
 *  - Read receipts, reactions, typing, save/delete are sent over the WebSocket
 *    when connected, falling back to REST for `markRead` / `save`.
 *  - Message BODIES are end-to-end encrypted (see `crypto.ts`). The conversation
 *    payload carries each message's `envelope` + per-recipient `keys`; decrypt
 *    with your identity key.
 */
import type { SetlogHttp } from "./http.js";
import type { SetlogSocket } from "./socket.js";
import type { MediaApi } from "./media.js";
import { parseUser, type User } from "./types.js";
import {
  encryptTextMessage,
  decryptTextMessage,
  encryptMedia,
  decryptMedia,
  mediaAad,
  wrapKeyForRecipients,
  unwrapKey,
  type MessageEnvelope,
  type WrappedKey,
  type IdentityKeyPair,
  type Recipient,
} from "./crypto.js";
import { randomUUID } from "node:crypto";

// --- models -----------------------------------------------------------------

/** A media attachment on a message (`c02`). */
export interface MessageMedia {
  path?: string;
  region?: string;
  mimeType?: string;
  captions?: unknown[];
  isIntro?: boolean;
  permission?: unknown;
}

/** A chat message (`a02` / `hg0.p`). Content is encrypted until decrypted. */
export interface Message {
  id: string;
  conversationId: string;
  senderId: string;
  senderName?: string;
  parentId?: string;
  type?: string;
  contentType?: string;
  timestamp?: number;
  /** Decrypted plaintext, once you decrypt the envelope (not on the wire). */
  text?: string;
  envelope?: MessageEnvelope;
  /** Per-recipient wrapped content keys. */
  keys: WrappedKey[];
  media: MessageMedia[];
  mediaCipherV?: number;
  isDeleted?: boolean;
  isLocal?: boolean;
  reactions?: unknown[];
  readBy?: unknown[];
  savedBy?: unknown[];
  replies?: unknown[];
  raw: Record<string, any>;
}

/** A conversation (`wf0` / `an0.y`). */
export interface Conversation {
  id: string;
  name?: string;
  participants: User[];
  messages: Message[];
  unreadCount: number;
  unreadDMCount: number;
  unreadMediaCount: number;
  streakCount: number;
  createdTimestamp: number;
  updatedTimestamp: number;
  lastReadTimestamp: number;
  typing: boolean;
  pinned: boolean;
  raw: Record<string, any>;
}

function parseMessage(raw: Record<string, any>): Message {
  const keys: WrappedKey[] = Array.isArray(raw.keys)
    ? raw.keys.map((k: any) => ({
        uid: k.uid,
        kid: k.kid,
        v: Number(k.v ?? 1),
        alg: k.alg,
        saltB64: k.saltB64,
        wrappedB64: k.wrappedB64,
      }))
    : [];
  const env = raw.envelope;
  return {
    id: raw.id ?? raw.messageId,
    conversationId: raw.conversationId ?? raw.conversation_id,
    senderId: raw.senderId,
    senderName: raw.senderName ?? undefined,
    parentId: raw.parentId ?? undefined,
    type: raw.type ?? raw.messageType ?? undefined,
    contentType: raw.contentType ?? undefined,
    timestamp: raw.timestamp != null ? Number(raw.timestamp) : undefined,
    envelope: env
      ? {
          v: Number(env.v ?? 1),
          alg: env.alg,
          aadB64: env.aadB64,
          combinedB64: env.combinedB64,
        }
      : undefined,
    keys,
    media: Array.isArray(raw.media) ? raw.media : raw.media ? [raw.media] : [],
    mediaCipherV: raw.mediaCipherV != null ? Number(raw.mediaCipherV) : undefined,
    isDeleted: Boolean(raw.isDeleted),
    isLocal: Boolean(raw.isLocal),
    reactions: raw.reactions ?? undefined,
    readBy: raw.readBy ?? undefined,
    savedBy: raw.savedBy ?? undefined,
    replies: raw.replies ?? undefined,
    raw,
  };
}

function parseConversation(raw: Record<string, any>): Conversation {
  let participants: User[] = [];
  if (Array.isArray(raw.participants)) {
    participants = raw.participants.map((p: any) => parseUser(p));
  } else if (raw.participants && typeof raw.participants === "object") {
    participants = Object.values(raw.participants).map((p: any) => parseUser(p));
  }
  const rawMsgs = raw.messages ?? raw.lastestMessage; // note: server typo "lastestMessage"
  let messages: Message[] = [];
  if (Array.isArray(rawMsgs)) messages = rawMsgs.map(parseMessage);
  else if (rawMsgs && typeof rawMsgs === "object")
    messages = [parseMessage(rawMsgs)];

  return {
    id: raw.id,
    name: raw.name ?? undefined,
    participants,
    messages,
    unreadCount: Number(raw.unreadCount ?? 0),
    unreadDMCount: Number(raw.unreadDMCount ?? 0),
    unreadMediaCount: Number(raw.unreadMediaCount ?? 0),
    streakCount: Number(raw.streakCount ?? 0),
    createdTimestamp: Number(raw.createdTimestamp ?? 0),
    updatedTimestamp: Number(raw.updatedTimestamp ?? 0),
    lastReadTimestamp: Number(raw.lastReadTimestamp ?? 0),
    typing: Boolean(raw.typing),
    pinned: Boolean(raw.pinned),
    raw,
  };
}

// --- reaction payload (socket) ----------------------------------------------

export interface ReactionInput {
  id: string;
  text: string;
  factor?: number;
  scale?: number;
  rotation?: number;
  /** [latitude, longitude] → serialised as "{lat, lng}". */
  location?: [number, number];
}

// --- API --------------------------------------------------------------------

/** E2E context the client supplies once you log in and load your identity key. */
export interface E2EContext {
  identity: IdentityKeyPair;
  userId: string;
}

export type MessageType = "chat" | "snap" | "collection";

export class ChatApi {
  /** Optional realtime channel. When connected, receipts/reactions go here. */
  socket?: SetlogSocket;
  /** Set by the client; needed for high-level send/decrypt helpers. */
  media?: MediaApi;
  /** Set by the client via `useIdentity` once identity + userId are known. */
  e2e?: E2EContext;

  constructor(
    private readonly http: SetlogHttp,
    socket?: SetlogSocket,
  ) {
    this.socket = socket;
  }

  // --- high-level E2E messaging ------------------------------------------

  private requireE2E(): E2EContext {
    if (!this.e2e) {
      throw new Error(
        "E2E identity not set. Call client.useIdentity(identity, userId) first.",
      );
    }
    return this.e2e;
  }

  /**
   * Build the recipient list (for key wrapping) from a conversation's
   * participants. Always includes yourself so you can read your own messages.
   * Participants without a public key are skipped.
   */
  recipientsFrom(participants: User[]): Recipient[] {
    const { identity, userId } = this.requireE2E();
    const map = new Map<string, Recipient>();
    map.set(userId, {
      uid: userId,
      publicKeyB64: identity.publicKeyB64,
      kid: identity.kid,
    });
    for (const p of participants) {
      if (p.userId && p.publicKey && !map.has(p.userId)) {
        map.set(p.userId, { uid: p.userId, publicKeyB64: p.publicKey, kid: p.kid });
      }
    }
    return [...map.values()];
  }

  /** Encrypt and send a text message. Returns `{ messageId }` from the server. */
  async sendText(
    conversationId: string,
    text: string,
    opts: { recipients: Recipient[]; type?: MessageType } = { recipients: [] },
  ): Promise<Record<string, any>> {
    const { identity, userId } = this.requireE2E();
    const type = opts.type ?? "chat";
    const messageId = randomUUID().toUpperCase();
    const { envelope, keys } = encryptTextMessage({
      conversationId,
      messageId,
      senderUid: userId,
      contentType: "text/plain",
      plaintext: text,
      identity,
      recipients: opts.recipients.length
        ? opts.recipients
        : this.recipientsFrom([]),
    });
    const body: Record<string, unknown> = {
      type,
      conversationId,
      messageId,
      contentType: "text/plain",
      envelope,
      keys,
    };
    if (type === "collection") body.clientTimestamp = Date.now();
    return this.sendMessage(conversationId, body);
  }

  /**
   * Encrypt a media buffer, upload it, wrap the key for recipients and post the
   * message. Returns `{ messageId }`. Requires `client.media`.
   */
  async sendMedia(
    conversationId: string,
    bytes: Uint8Array,
    mimeType: string,
    opts: {
      recipients: Recipient[];
      type?: MessageType;
      permission?: string;
      region?: string;
      /** Optional caption overlay (plaintext — not E2E encrypted). */
      caption?: string;
    } = { recipients: [] },
  ): Promise<Record<string, any>> {
    const { identity, userId } = this.requireE2E();
    if (!this.media) throw new Error("client.media not available for sendMedia.");
    const type = opts.type ?? "chat";
    const region = opts.region ?? "ap-northeast-2";
    const messageId = randomUUID().toUpperCase();

    // 1) encrypt (cipherV=1; AAD binds conv/message/sender/mime)
    const aad = mediaAad(conversationId, messageId, userId, mimeType, 1);
    const { key: mediaKey, data } = encryptMedia(bytes, aad);
    // 2) upload to S3
    const ticket = await this.media.upload(data, mimeType, { region, encrypted: true });
    // 3) wrap the media key per recipient
    const keys = wrapKeyForRecipients(
      mediaKey,
      conversationId,
      userId,
      identity,
      opts.recipients.length ? opts.recipients : this.recipientsFrom([]),
    );
    // 4) post
    const body: Record<string, unknown> = {
      type,
      conversationId,
      messageId,
      contentType: mimeType,
      keys,
      media: {
        path: ticket.key,
        region: ticket.region,
        mimeType,
        permission: opts.permission ?? "allow_saving",
        // captions are plaintext metadata (text, position, style)
        ...(opts.caption
          ? { captions: [{ text: opts.caption, translation: "{0, 0}", style: 0 }] }
          : {}),
      },
      mediaCipherV: 1,
    };
    if (type === "collection") body.clientTimestamp = Date.now();
    return this.sendMessage(conversationId, body);
  }

  /** Decrypt a text message's envelope. `senderPublicKeyB64` defaults to yours. */
  decryptText(message: Message, senderPublicKeyB64?: string): string {
    const { identity, userId } = this.requireE2E();
    if (!message.envelope) throw new Error("Message has no text envelope.");
    const myKey = message.keys.find((k) => k.uid === userId && k.kid === identity.kid)
      ?? message.keys.find((k) => k.uid === userId);
    if (!myKey) throw new Error("No wrapped key for me on this message.");
    return decryptTextMessage({
      conversationId: message.conversationId,
      messageId: message.id,
      senderUid: message.senderId,
      contentType: message.contentType,
      envelope: message.envelope,
      myWrappedKey: myKey,
      senderPublicKeyB64:
        senderPublicKeyB64 ??
        (message.senderId === userId ? identity.publicKeyB64 : ""),
      identity,
    });
  }

  /** Download + decrypt a media message's payload. Returns the plaintext bytes. */
  async decryptMediaMessage(
    message: Message,
    senderPublicKeyB64?: string,
  ): Promise<Uint8Array> {
    const { identity, userId } = this.requireE2E();
    if (!this.media) throw new Error("client.media not available.");
    const media = message.media[0];
    if (!media?.path) throw new Error("Message has no media.");
    const myKey =
      message.keys.find((k) => k.uid === userId && k.kid === identity.kid) ??
      message.keys.find((k) => k.uid === userId);
    if (!myKey) throw new Error("No wrapped key for me on this message.");
    const senderPub =
      senderPublicKeyB64 ??
      (message.senderId === userId ? identity.publicKeyB64 : "");
    const mediaKey = unwrapKey(myKey, message.conversationId, message.senderId, senderPub, identity);
    const enc = await this.media.download(media.path);
    const cipherV = message.mediaCipherV ?? 1;
    const aad = mediaAad(
      message.conversationId,
      message.id,
      message.senderId,
      media.mimeType ?? "application/octet-stream",
      cipherV,
    );
    return decryptMedia(enc, mediaKey, aad);
  }

  // --- REST ---

  /** `GET chat/conversations` — all conversations for the current user. */
  async listConversations(): Promise<Conversation[]> {
    const res = await this.http.get<Record<string, any>>("chat/conversations");
    const arr = Array.isArray(res.conversations) ? res.conversations : [];
    return arr.map(parseConversation);
  }

  /**
   * `POST chat/conversation` — fetch or create the conversation with these
   * participants (body `{ participantUIDs }`).
   */
  async getOrCreateConversation(
    participantUIDs: string[],
  ): Promise<Conversation | null> {
    const res = await this.http.post<Record<string, any>>("chat/conversation", {
      participantUIDs,
    });
    const c = res.conversation;
    return c ? parseConversation(c) : null;
  }

  /**
   * `GET chat/{conversationId}/messages?sinceTimestamp&sinceId` — message history
   * for a conversation or collection. `sinceTimestamp=0` returns from the start.
   */
  async getMessages(
    conversationId: string,
    sinceTimestamp = 0,
    sinceId = "",
  ): Promise<Message[]> {
    const res = await this.http.get<Record<string, any>>(
      `chat/${conversationId}/messages`,
      { sinceTimestamp: sinceTimestamp < 0 ? 0 : sinceTimestamp, sinceId },
    );
    const arr = Array.isArray(res.messages) ? res.messages : [];
    return arr.map(parseMessage);
  }

  /**
   * `POST chat/{conversationId}/message` — send a message. `body` is the full
   * message map (type, messageId, keys[], envelope?, media{...}, mediaCipherV…),
   * as produced by the encrypt helpers. Returns the server `{ messageId }`.
   */
  sendMessage(
    conversationId: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, any>> {
    return this.http.post(`chat/${conversationId}/message`, body);
  }

  /**
   * Poll a conversation for new messages and invoke `onMessage` for each one.
   *
   * The setlog WebSocket carries only presence/receipts (typing, reactions, read
   * receipts) — message DELIVERY is via FCM push + REST fetch. Since a headless
   * client can't easily receive FCM, polling `getMessages` is the practical way
   * to receive. Returns a stop function.
   */
  watchMessages(
    conversationId: string,
    onMessage: (m: Message) => void,
    opts: { intervalMs?: number; sinceTimestamp?: number } = {},
  ): () => void {
    const intervalMs = opts.intervalMs ?? 5_000;
    let since = opts.sinceTimestamp ?? Date.now();
    const seen = new Set<string>();
    let stopped = false;

    const tick = async () => {
      if (stopped) return;
      try {
        const msgs = await this.getMessages(conversationId, since);
        for (const m of msgs) {
          if (m.id && !seen.has(m.id)) {
            seen.add(m.id);
            if (m.timestamp && m.timestamp > since) since = m.timestamp;
            onMessage(m);
          }
        }
      } catch {
        /* transient; retry next tick */
      }
      if (!stopped) timer = setTimeout(tick, intervalMs);
    };
    let timer = setTimeout(tick, 0);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  /** `POST chat/message/editMediaCaption` → updated message. */
  async editMediaCaption(
    conversationId: string,
    messageId: string,
    captionText: string,
  ): Promise<Message | null> {
    const res = await this.http.post<Record<string, any>>(
      "chat/message/editMediaCaption",
      { conversationId, messageId, captionText },
    );
    const m = res.message ?? res.mesage; // server has a "mesage" fallback typo
    return m ? parseMessage(m) : null;
  }

  /** `POST message/report` — report a message in a collection. */
  reportMessage(
    collectionId: string,
    messageId: string,
  ): Promise<Record<string, any>> {
    return this.http.post("message/report", { collectionId, messageId });
  }

  // --- read / save (socket-first, REST fallback) ---

  /** Mark messages read. Uses the socket when connected, else REST. */
  async markRead(conversationId: string, messageIds: string[]): Promise<void> {
    const ids = [...new Set(messageIds.filter((s) => s && s.trim()))];
    if (!conversationId || ids.length === 0) return;
    if (this.socket) {
      this.socket.send("markRead", { conversationId, messageIds: ids });
      return;
    }
    await this.http.post("chat/message/markRead", {
      conversationId,
      messageIds: ids,
    });
  }

  /** Mark a message saved (bookmarked). Socket when connected, else REST. */
  async save(conversationId: string, messageId: string): Promise<void> {
    if (!conversationId || !messageId) return;
    if (this.socket) {
      this.socket.send("markSaved", { conversationId, messageId });
      return;
    }
    await this.http.post("chat/message/save", { conversationId, messageId });
  }

  // --- socket-only actions ---

  /** Update the read timestamp for a conversation (`updateReadTimestamp`). */
  updateReadTimestamp(
    conversationId: string,
    conversationType: "chat" | "collection" = "chat",
  ): void {
    this.requireSocket().send("updateReadTimestamp", {
      conversationId,
      conversationType,
    });
  }

  /** Send a typing indicator. */
  typing(conversationId: string, isTyping = true): void {
    this.requireSocket().send("typing", { conversationId, typing: isTyping });
  }

  /** Send a reaction (`sendReaction`). */
  sendReaction(
    conversationId: string,
    messageId: string,
    r: ReactionInput,
  ): void {
    const data: Record<string, unknown> = {
      conversationId,
      messageId,
      id: r.id,
      text: r.text,
    };
    if (r.factor) data.factor = r.factor;
    if (r.scale) data.scale = r.scale;
    if (r.rotation) data.rotation = r.rotation;
    if (r.location) data.location = `{${r.location[0]}, ${r.location[1]}}`;
    this.requireSocket().send("sendReaction", data);
  }

  /** Delete a message (`deleteMessage` over the socket). */
  deleteMessage(conversationId: string, messageId: string): void {
    this.requireSocket().send("deleteMessage", { conversationId, messageId });
  }

  private requireSocket(): SetlogSocket {
    if (!this.socket) {
      throw new Error(
        "This action requires a realtime socket. Pass one to ChatApi / SetlogClient.",
      );
    }
    return this.socket;
  }
}
