/**
 * Data models reverse-engineered from the setlog app.
 * User mapping comes from the response parser `it2.j`.
 */

/** A conversation summary embedded in the user payload. */
export interface ConversationRef {
  id: string;
  unreadCount: number;
}

/** The `user` object returned by login / profile endpoints. */
export interface User {
  userId: string;
  /** Display name; app defaults to "setlog" when absent. */
  name: string;
  lastName?: string;
  avatarUrl?: string;
  /** Passkey public key. */
  publicKey?: string;
  /** Key id. */
  kid?: string;
  /** Shareable PIN. */
  pin?: string;
  /** JWT used as the `jwt-key` header on subsequent requests. */
  token?: string;
  deviceToken?: string;
  region?: string;
  language?: string;
  timezone?: string;
  backupEmail?: string;
  backupEmailVerified: boolean;
  backupEmailEnabled: boolean;
  pushFrequency: number;
  score: number;
  friendRequestsCount: number;
  unreadCount: number;
  conversations: ConversationRef[];
  tintColor?: string;
}

/** Parse a raw `user` JSON object into a typed `User`, matching `it2.j`. */
export function parseUser(raw: Record<string, any>): User {
  const conversations: ConversationRef[] = Array.isArray(raw.conversations)
    ? raw.conversations.map((c: any) => ({
        id: String(c.id),
        unreadCount: Number(c.unreadCount ?? 0),
      }))
    : [];
  return {
    userId: raw.userId,
    name: raw.name && String(raw.name).length > 0 ? raw.name : "setlog",
    lastName: raw.lastName ?? undefined,
    avatarUrl: raw.avatarUrl ?? undefined,
    publicKey: raw.publicKey ?? undefined,
    kid: raw.kid ?? undefined,
    pin: raw.pin ?? undefined,
    token: raw.token ?? undefined,
    deviceToken: raw.deviceToken ?? undefined,
    region: raw.region ?? undefined,
    language: raw.language ?? undefined,
    timezone: raw.timezone ?? undefined,
    backupEmail: raw.backupEmail ?? undefined,
    backupEmailVerified: Boolean(raw.backupEmailVerified),
    backupEmailEnabled: Boolean(raw.backupEmailEnabled),
    pushFrequency: Number(raw.pushFrequency ?? 0),
    score: Number(raw.score ?? 0),
    friendRequestsCount: Number(raw.friendRequestsCount ?? 0),
    unreadCount: Number(raw.unreadCount ?? 0),
    conversations,
    tintColor: raw.tintColor ?? undefined,
  };
}
