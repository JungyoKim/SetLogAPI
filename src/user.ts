/**
 * User endpoints (`user/*`).
 *
 * `user/profile` is dual-purpose in the app:
 *   - GET  (empty query)            → fetch the current user.
 *   - POST (partial field map)      → update those fields (e.g. {region}, {backupEmail}).
 */
import type { SetlogHttp } from "./http.js";
import { parseUser, type User } from "./types.js";

/** Fields accepted by `POST user/profile` (all optional, partial update). */
export interface ProfileUpdate {
  name?: string;
  lastName?: string;
  avatarUrl?: string;
  tintColor?: string;
  region?: string;
  language?: string;
  timezone?: string;
  backupEmail?: string;
  pushFrequency?: number;
}

export class UserApi {
  constructor(private readonly http: SetlogHttp) {}

  /** `GET user/profile` — the authenticated user. */
  async getProfile(): Promise<User> {
    const res = await this.http.get<Record<string, any>>("user/profile");
    // GET returns the user object directly (parsed by the app's `h()` → it2.j).
    return parseUser(res.user ?? res);
  }

  /** `POST user/profile` — partial update; returns the raw server response. */
  updateProfile(update: ProfileUpdate): Promise<Record<string, any>> {
    return this.http.post("user/profile", { ...update });
  }

  /** `POST user/userFromPin` — look up a user by their shareable PIN. */
  async getUserFromPin(pin: string): Promise<User | null> {
    const res = await this.http.post<Record<string, any>>("user/userFromPin", {
      pin,
    });
    const u = res?.user;
    return u ? parseUser(u) : null;
  }

  /** `POST user/deleteAccount` — permanently delete the account. */
  deleteAccount(): Promise<Record<string, any>> {
    return this.http.post("user/deleteAccount", {});
  }

  // --- Push notification tokens -------------------------------------------
  // Paths confirmed from the APK; body key is the FCM/device token.

  /** `POST user/addNotificationToken`. */
  addNotificationToken(token: string): Promise<Record<string, any>> {
    return this.http.post("user/addNotificationToken", { token });
  }
  /** `POST user/removeNotificationToken`. */
  removeNotificationToken(token: string): Promise<Record<string, any>> {
    return this.http.post("user/removeNotificationToken", { token });
  }

  // --- Dedicated single-field update endpoints ----------------------------
  // These paths exist in the APK alongside `user/profile`. Bodies below are
  // best-effort (single field); prefer `updateProfile` which is verified.

  /** `POST user/updateUserName`. */
  updateUserName(name: string): Promise<Record<string, any>> {
    return this.http.post("user/updateUserName", { name });
  }
  /** `POST user/updateAvatarUrl`. */
  updateAvatarUrl(avatarUrl: string): Promise<Record<string, any>> {
    return this.http.post("user/updateAvatarUrl", { avatarUrl });
  }
  /** `POST user/updateTintColor`. */
  updateTintColor(tintColor: string): Promise<Record<string, any>> {
    return this.http.post("user/updateTintColor", { tintColor });
  }
}
