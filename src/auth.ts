/**
 * Authentication endpoints (`auth/*`).
 *
 * Three login paths exist in the app:
 *  - Google sign-in       (`auth/loginWithGoogle`)
 *  - Passkey / WebAuthn   (`auth/generateRegistrationOptions`, `verify*`)
 *  - Backup-email OTP      (`auth/backup-email/login/*`)
 */
import type { SetlogHttp } from "./http.js";
import { parseUser, type User } from "./types.js";

/** Request body for `auth/loginWithGoogle`. */
export interface GoogleLoginParams {
  /** Google OAuth ID token. */
  idToken: string;
  googleUserId: string;
  nonce: string;
  name?: string;
  lastName?: string;
  region?: string;
  language?: string;
  timezone?: string;
  /** Passkey public key (optional at first login). */
  publicKey?: string;
  avatarUrl?: string;
  email?: string;
}

export type GoogleLoginResult =
  | { status: "needs_onboarding"; user?: undefined }
  | { status: "ok"; user: User };

export class AuthApi {
  constructor(private readonly http: SetlogHttp) {}

  /**
   * `POST auth/loginWithGoogle`.
   * On success the returned `user.token` is set as the client's `jwt-key`.
   */
  async loginWithGoogle(params: GoogleLoginParams): Promise<GoogleLoginResult> {
    const res = await this.http.post<Record<string, any>>(
      "auth/loginWithGoogle",
      { ...params },
    );
    if (res?.status === "needs_onboarding") {
      return { status: "needs_onboarding" };
    }
    const user = parseUser(res.user ?? {});
    if (user.token) this.http.token = user.token;
    return { status: "ok", user };
  }

  // --- Backup-email OTP login ---------------------------------------------

  /** `POST auth/backup-email/login/start` — send a login code to an email. */
  backupEmailLoginStart(email: string): Promise<Record<string, any>> {
    return this.http.post("auth/backup-email/login/start", { email });
  }

  /**
   * `POST auth/backup-email/login/verify` — verify the code, returns user+token.
   * Sets the client token on success.
   */
  async backupEmailLoginVerify(
    email: string,
    code: string,
  ): Promise<User> {
    const res = await this.http.post<Record<string, any>>(
      "auth/backup-email/login/verify",
      { email, code },
    );
    const user = parseUser(res.user ?? res);
    if (user.token) this.http.token = user.token;
    return user;
  }

  /** `POST auth/backup-email/start` — start verifying a backup email on the account. */
  backupEmailStart(email: string): Promise<Record<string, any>> {
    return this.http.post("auth/backup-email/start", { email });
  }

  /** `POST auth/backup-email/verify` — confirm the backup-email code. */
  backupEmailVerify(email: string, code: string): Promise<Record<string, any>> {
    return this.http.post("auth/backup-email/verify", { email, code });
  }

  // --- Passkey / WebAuthn (raw passthrough; payloads TBD) ------------------

  /** `POST auth/generateRegistrationOptions`. */
  generateRegistrationOptions(userId: string): Promise<Record<string, any>> {
    return this.http.post("auth/generateRegistrationOptions", { userId });
  }
  /** `POST auth/verifyRegistrationResponse`. */
  verifyRegistrationResponse(body: Record<string, unknown>): Promise<Record<string, any>> {
    return this.http.post("auth/verifyRegistrationResponse", body);
  }
  /** `POST auth/verifyAuthenticationResponse`. */
  verifyAuthenticationResponse(body: Record<string, unknown>): Promise<Record<string, any>> {
    return this.http.post("auth/verifyAuthenticationResponse", body);
  }
  /** `POST auth/updatePublicKey` — register/rotate your X25519 identity public key. */
  updatePublicKey(body: Record<string, unknown>): Promise<Record<string, any>> {
    return this.http.post("auth/updatePublicKey", body);
  }

  /** `POST auth/diagnostics` — send an arbitrary diagnostics payload. */
  diagnostics(payload: Record<string, unknown>): Promise<Record<string, any>> {
    return this.http.post("auth/diagnostics", payload);
  }
}
