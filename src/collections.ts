/**
 * Collections endpoints (`mn2` in the app).
 *
 * A "collection" is a group space that reuses the conversation model (`wf0`),
 * so listings/lookups return the same shape as chat conversations.
 */
import type { SetlogHttp } from "./http.js";
import type { Conversation } from "./chat.js";
// Reuse the conversation parser by going through ChatApi's shape.
import { parseUser, type User } from "./types.js";

// Local lightweight parser (collections share the conversation schema).
function parseCollection(raw: Record<string, any>): Conversation {
  let participants: User[] = [];
  if (Array.isArray(raw.participants)) {
    participants = raw.participants.map((p: any) => parseUser(p));
  } else if (raw.participants && typeof raw.participants === "object") {
    participants = Object.values(raw.participants).map((p: any) => parseUser(p));
  }
  return {
    id: raw.id,
    name: raw.name ?? undefined,
    participants,
    messages: [],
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

export interface CreateCollectionParams {
  participantUIDs: string[];
  name: string;
  maxParticipants: number;
}

export class CollectionsApi {
  constructor(private readonly http: SetlogHttp) {}

  /** `GET collections` — the current user's collections. */
  async list(): Promise<Conversation[]> {
    const res = await this.http.get<Record<string, any>>("collections");
    const arr = Array.isArray(res.collections) ? res.collections : [];
    return arr.map(parseCollection);
  }

  /** `POST collections` — create a collection. */
  async create(params: CreateCollectionParams): Promise<Conversation | null> {
    const res = await this.http.post<Record<string, any>>("collections", {
      participantUIDs: params.participantUIDs,
      name: params.name,
      maxParticipants: params.maxParticipants,
    });
    const c = res.collection ?? res;
    return c ? parseCollection(c) : null;
  }

  /** `POST collections/collectionFromPin` — look up a collection by PIN. */
  async fromPin(pin: string): Promise<Conversation | null> {
    const res = await this.http.post<Record<string, any>>(
      "collections/collectionFromPin",
      { pin },
    );
    const c = res.collection;
    return c ? parseCollection(c) : null;
  }

  /** `POST collections/{id}/join`. */
  join(collectionId: string): Promise<Record<string, any>> {
    return this.http.post(`collections/${collectionId}/join`, {});
  }

  /** `POST collections/{id}/leave`. */
  leave(collectionId: string): Promise<Record<string, any>> {
    return this.http.post(`collections/${collectionId}/leave`, {});
  }

  /** `DELETE collections/{id}`. */
  delete(collectionId: string): Promise<Record<string, any>> {
    return this.http.request("DELETE", `collections/${collectionId}`);
  }

  /**
   * `GET collection/{id}/messageDaysInMonth` — days in a month that have
   * messages (calendar view). Returns the raw `{ days: [...] }`.
   */
  messageDaysInMonth(
    collectionId: string,
    year: number,
    month: number,
    timeZone?: string,
  ): Promise<Record<string, any>> {
    return this.http.get(`collection/${collectionId}/messageDaysInMonth`, {
      year,
      month,
      timeZone,
    });
  }
}
