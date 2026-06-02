/**
 * Device-to-device identity key transfer (`v12` key-transfer methods).
 *
 * This lets an existing account move its X25519 identity key from an old device
 * to a new one (so message history stays decryptable). Most unofficial clients
 * generate a FRESH identity key instead (see `crypto.generateIdentityKeyPair`)
 * and don't need this — it's provided for completeness.
 *
 * Flow
 * ----
 *  Old device:  createSession(device) → poll getSession(id) until claimed →
 *               uploadEnvelope(id, sealed-identity-key) → ... → complete(id, ...)
 *  New device:  claim(code, transferPublicKey) → download+open the envelope →
 *               complete(id, { importedKid, deactivateOldDevice })
 *
 * Envelope crypto: ephemeral X25519 + HKDF-SHA256 + ChaCha20-Poly1305
 * (see `crypto.sealTransferEnvelope` / `openTransferEnvelope`). The transfer
 * AAD/info string is:
 *   "key-transfer:v1|transfer:<sid>|user:<uid>|old:<oldKid>|new:<newKid>|kid:<kid>"
 */
import type { SetlogHttp } from "./http.js";
import {
  generateIdentityKeyPair,
  identityFromPrivateKey,
  openTransferEnvelope,
  b64,
  type TransferEnvelope,
  type IdentityKeyPair,
} from "./crypto.js";
import { randomUUID } from "node:crypto";

export interface DeviceInfo {
  deviceId: string;
  platform: string;
  name: string;
  appVersion: string;
}

/** Build the transfer AAD/info string (`v12.l0`). */
export function transferInfo(params: {
  sessionId: string;
  userId: string;
  oldKid: string;
  newKid: string;
  kid: string;
}): Uint8Array {
  return new TextEncoder().encode(
    `key-transfer:v1|transfer:${params.sessionId}|user:${params.userId}` +
      `|old:${params.oldKid}|new:${params.newKid}|kid:${params.kid}`,
  );
}

export class KeyTransferApi {
  constructor(private readonly http: SetlogHttp) {}

  /** `POST key-transfer/sessions` — old device starts a transfer. */
  createSession(device: DeviceInfo): Promise<Record<string, any>> {
    return this.http.post("key-transfer/sessions", { device });
  }

  /** `GET key-transfer/sessions/{id}` — poll session state. */
  getSession(sessionId: string): Promise<Record<string, any>> {
    return this.http.get(`key-transfer/sessions/${sessionId}`);
  }

  /** `POST key-transfer/sessions/claim` — new device claims a transfer. */
  claim(body: Record<string, unknown>): Promise<Record<string, any>> {
    return this.http.post("key-transfer/sessions/claim", body);
  }

  /** `GET key-transfer/sessions/{id}/payload` — the sealed identity-key envelope. */
  getPayload(sessionId: string): Promise<Record<string, any>> {
    return this.http.get(`key-transfer/sessions/${sessionId}/payload`);
  }

  /**
   * New-device convenience: claim a transfer with the 8-digit code from the old
   * phone. Generates the ephemeral transfer keypair and returns it (keep the
   * private key to decrypt the payload after the phone approves).
   */
  async startClaim(
    code: string,
    device: DeviceInfo,
  ): Promise<{ sessionId: string; ephemeral: IdentityKeyPair; session: Record<string, any> }> {
    const ephemeral = generateIdentityKeyPair();
    const session = await this.claim({
      code: code.replace(/\s+/g, ""),
      recipientEphemeralPubB64: ephemeral.publicKeyB64,
      device,
    });
    const sessionId = session.sessionId ?? session.id ?? session.session?.id;
    return { sessionId, ephemeral, session };
  }

  /**
   * Poll until the old phone uploads the sealed key (state `payload_uploaded`),
   * then download + decrypt it with the ephemeral private key and return the
   * recovered identity keypair. Call `complete` afterwards.
   */
  async waitAndImport(
    sessionId: string,
    ephemeral: IdentityKeyPair,
    opts: { timeoutMs?: number; intervalMs?: number } = {},
  ): Promise<{ identity: IdentityKeyPair; sourceTag?: string }> {
    const timeoutMs = opts.timeoutMs ?? 120_000;
    const intervalMs = opts.intervalMs ?? 3_000;
    const deadline = Date.now() + timeoutMs;
    let env: Record<string, any> | undefined;
    while (Date.now() < deadline) {
      const res = await this.getPayload(sessionId).catch(() => undefined);
      env = res?.envelope ?? (res?.ctB64 ? res : undefined);
      if (env) break;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    if (!env) throw new Error("Timed out waiting for the old device to upload the key.");
    const opened = openTransferEnvelope(env as TransferEnvelope, ephemeral.privateKey);
    const payload = JSON.parse(new TextDecoder().decode(opened)) as {
      identityPrivateKeyB64: string;
      sourceTag?: string;
    };
    const identity = identityFromPrivateKey(b64.decode(payload.identityPrivateKeyB64));
    return { identity, sourceTag: payload.sourceTag };
  }

  /** Default device info for this client. */
  static defaultDevice(name = "setlog-unofficial"): DeviceInfo {
    return { deviceId: randomUUID(), platform: "android", name, appVersion: "1.0" };
  }

  /** `POST key-transfer/sessions/{id}/upload` — old device uploads the sealed key. */
  uploadEnvelope(
    sessionId: string,
    envelope: TransferEnvelope,
  ): Promise<Record<string, any>> {
    return this.http.post(`key-transfer/sessions/${sessionId}/upload`, {
      envelope: { ...envelope },
    });
  }

  /** `POST key-transfer/sessions/{id}/complete`. */
  complete(
    sessionId: string,
    opts: { importedKid: string; deactivateOldDevice?: boolean },
  ): Promise<Record<string, any>> {
    return this.http.post(`key-transfer/sessions/${sessionId}/complete`, {
      importedKid: opts.importedKid,
      deactivateOldDevice: opts.deactivateOldDevice ?? false,
    });
  }
}
