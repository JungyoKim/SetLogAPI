/**
 * End-to-end encryption for setlog chat messages.
 *
 * Reverse-engineered from `hz1` (encrypt/decrypt), `w2` (key derivation),
 * `kz1` (envelope) and `c12` (per-recipient wrapped key).
 *
 * Scheme
 * ------
 *  - Identity keys are X25519 keypairs. `kid = base64url(sha256(pub)[:16])`.
 *  - Each message has a random 32-byte CONTENT KEY.
 *  - Content is sealed with ChaCha20-Poly1305 (12-byte random nonce prepended):
 *        combined = nonce || ciphertext+tag
 *    AAD = "msg:enc:v1|conv:<id>|msg:<id>|sender:<uid>|type:<contentType>"
 *  - The content key is wrapped PER RECIPIENT with a static-static ECDH key:
 *        shared  = X25519(senderIdentityPriv, recipientIdentityPub)
 *        wrapKey = HKDF-SHA256(ikm=shared, salt=<32 random>, info=wrapAAD, len=32)
 *        wrapped = ChaCha20-Poly1305(wrapKey).seal(contentKey)
 *    wrapAAD = "msg:enc:v1|conv:<id>|msg:media-key|sender:<uid>|type:application/octet-stream"
 *    (note the literal "media-key" in the msg slot — same wrap is reused for the
 *     media key on media messages.)
 *  - To decrypt, the recipient recomputes the same shared secret with
 *        X25519(myIdentityPriv, senderIdentityPub).
 */
import { x25519 } from "@noble/curves/ed25519.js";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

const NONCE_LEN = 12;
const KEY_LEN = 32;
const enc = new TextEncoder();
const dec = new TextDecoder();

// --- base64 helpers ---------------------------------------------------------

export const b64 = {
  encode: (b: Uint8Array): string => Buffer.from(b).toString("base64"),
  decode: (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "base64")),
  encodeUrl: (b: Uint8Array): string =>
    Buffer.from(b).toString("base64url"), // no padding
};

// --- identity keys ----------------------------------------------------------

export interface IdentityKeyPair {
  /** 32-byte X25519 private key. */
  privateKey: Uint8Array;
  /** 32-byte X25519 public key. */
  publicKey: Uint8Array;
  /** Base64 (standard) of the public key — what the server stores. */
  publicKeyB64: string;
  /** Key id derived from the public key. */
  kid: string;
}

/** `kid = base64url(sha256(publicKey)[:16])` (matches `w2.V`). */
export function kidFromPublicKey(publicKey: Uint8Array): string {
  return b64.encodeUrl(sha256(publicKey).slice(0, 16));
}

/** Generate a fresh identity keypair for an unofficial client. */
export function generateIdentityKeyPair(): IdentityKeyPair {
  const privateKey = x25519.utils.randomSecretKey();
  const publicKey = x25519.getPublicKey(privateKey);
  return {
    privateKey,
    publicKey,
    publicKeyB64: b64.encode(publicKey),
    kid: kidFromPublicKey(publicKey),
  };
}

/** Restore an identity keypair from a saved 32-byte private key. */
export function identityFromPrivateKey(privateKey: Uint8Array): IdentityKeyPair {
  const publicKey = x25519.getPublicKey(privateKey);
  return {
    privateKey,
    publicKey,
    publicKeyB64: b64.encode(publicKey),
    kid: kidFromPublicKey(publicKey),
  };
}

// --- primitives -------------------------------------------------------------

/** AAD/info string builder (`hz1.g`). */
export function infoBytes(
  conv: string,
  msg: string,
  sender: string,
  type: string,
  v: number,
): Uint8Array {
  return enc.encode(
    `msg:enc:v${v}|conv:${conv}|msg:${msg}|sender:${sender}|type:${type}`,
  );
}

/** X25519 ECDH + HKDF-SHA256 → 32-byte key (`hz1.e` / `w2.R`). */
export function deriveKey(
  privateKey: Uint8Array,
  publicKey: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
): Uint8Array {
  const shared = x25519.getSharedSecret(privateKey, publicKey);
  // App passes null salt when empty; HKDF treats that as a zero-filled salt.
  const saltArg = salt.length !== 0 ? salt : new Uint8Array(32);
  return hkdf(sha256, shared, saltArg, info, KEY_LEN);
}

/** ChaCha20-Poly1305 seal → `nonce(12) || ciphertext+tag` (`hz1.b`). */
export function aeadSeal(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Uint8Array {
  const nonce = x25519.utils.randomSecretKey().slice(0, NONCE_LEN);
  const ct = chacha20poly1305(key, nonce, aad).encrypt(plaintext);
  const out = new Uint8Array(NONCE_LEN + ct.length);
  out.set(nonce, 0);
  out.set(ct, NONCE_LEN);
  return out;
}

/** ChaCha20-Poly1305 open of `nonce(12) || ciphertext+tag` (`hz1.a`). */
export function aeadOpen(
  key: Uint8Array,
  combined: Uint8Array,
  aad: Uint8Array,
): Uint8Array {
  if (combined.length <= NONCE_LEN) {
    throw new Error("Malformed ChaCha20-Poly1305 payload");
  }
  const nonce = combined.slice(0, NONCE_LEN);
  const ct = combined.slice(NONCE_LEN);
  return chacha20poly1305(key, nonce, aad).decrypt(ct);
}

// --- message envelope types (wire format) -----------------------------------

/** `kz1` — the encrypted content envelope. */
export interface MessageEnvelope {
  v: number;
  alg: "CHACHA20-POLY1305" | string;
  aadB64: string;
  combinedB64: string;
}

/** `c12` — a per-recipient wrapped content key. */
export interface WrappedKey {
  uid: string;
  kid: string;
  v: number;
  alg: "X25519-HKDF-SHA256+CHACHA20-POLY1305" | string;
  saltB64: string;
  wrappedB64: string;
}

export interface Recipient {
  uid: string;
  /** Base64 (standard) X25519 public key, as returned in the user profile. */
  publicKeyB64: string;
  /** Optional kid; derived from the public key when absent. */
  kid?: string;
}

const WRAP_ALG = "X25519-HKDF-SHA256+CHACHA20-POLY1305";
const CONTENT_ALG = "CHACHA20-POLY1305";

// --- high-level encrypt / decrypt -------------------------------------------

export interface EncryptTextParams {
  conversationId: string;
  messageId: string;
  senderUid: string;
  contentType?: string; // default "text/plain"
  plaintext: string;
  identity: IdentityKeyPair;
  /** All participants who must be able to read (usually INCLUDING the sender). */
  recipients: Recipient[];
}

export interface EncryptedText {
  envelope: MessageEnvelope;
  keys: WrappedKey[];
}

/**
 * Wrap a symmetric key (content key or media key) for each recipient using
 * static-static X25519 ECDH + HKDF-SHA256 (mirrors `hz1.n`). The wrap AAD uses
 * the literal "media-key" in the msg slot regardless of message kind.
 */
export function wrapKeyForRecipients(
  key: Uint8Array,
  conversationId: string,
  senderUid: string,
  identity: IdentityKeyPair,
  recipients: Recipient[],
): WrappedKey[] {
  const wrapAad = infoBytes(
    conversationId,
    "media-key",
    senderUid,
    "application/octet-stream",
    1,
  );
  return recipients.map((r) => {
    const recipientPub = b64.decode(r.publicKeyB64);
    const salt = x25519.utils.randomSecretKey();
    const wrapKey = deriveKey(identity.privateKey, recipientPub, salt, wrapAad);
    return {
      uid: r.uid,
      kid: r.kid ?? kidFromPublicKey(recipientPub),
      v: 1,
      alg: WRAP_ALG,
      saltB64: b64.encode(salt),
      wrappedB64: b64.encode(aeadSeal(wrapKey, key, wrapAad)),
    };
  });
}

/** Unwrap a symmetric key addressed to me (mirrors `hz1.l`). */
export function unwrapKey(
  myWrappedKey: WrappedKey,
  conversationId: string,
  senderUid: string,
  senderPublicKeyB64: string,
  identity: IdentityKeyPair,
): Uint8Array {
  const wrapAad = infoBytes(
    conversationId,
    "media-key",
    senderUid,
    "application/octet-stream",
    1,
  );
  const wrapKey = deriveKey(
    identity.privateKey,
    b64.decode(senderPublicKeyB64),
    b64.decode(myWrappedKey.saltB64),
    wrapAad,
  );
  return aeadOpen(wrapKey, b64.decode(myWrappedKey.wrappedB64), wrapAad);
}

/** Encrypt a text message (mirrors `hz1.f` + `hz1.n`). */
export function encryptTextMessage(p: EncryptTextParams): EncryptedText {
  const contentType = p.contentType ?? "text/plain";
  const contentKey = x25519.utils.randomSecretKey(); // 32 random bytes

  const contentAad = infoBytes(
    p.conversationId,
    p.messageId,
    p.senderUid,
    contentType,
    1,
  );
  const combined = aeadSeal(contentKey, enc.encode(p.plaintext), contentAad);
  const envelope: MessageEnvelope = {
    v: 1,
    alg: CONTENT_ALG,
    aadB64: b64.encode(contentAad),
    combinedB64: b64.encode(combined),
  };

  const keys = wrapKeyForRecipients(
    contentKey,
    p.conversationId,
    p.senderUid,
    p.identity,
    p.recipients,
  );
  return { envelope, keys };
}

// --- media encryption (mirrors hz1.i / hz1.c) -------------------------------

/** AAD for media payloads. cipherV>=2 uses fixed slots; v1 uses conv/msg. */
export function mediaAad(
  conversationId: string,
  messageId: string,
  senderUid: string,
  mimeType: string,
  cipherV: number,
): Uint8Array {
  return cipherV >= 2
    ? infoBytes("media-v2", "shared-media", senderUid, mimeType, cipherV)
    : infoBytes(conversationId, messageId, senderUid, mimeType, 1);
}

export interface EncryptMediaResult {
  /** 32-byte media key (wrap with `wrapKeyForRecipients`). */
  key: Uint8Array;
  /** nonce(12) || ciphertext+tag — upload these bytes to S3. */
  data: Uint8Array;
}

/** Encrypt a media buffer with a fresh key (ChaCha20-Poly1305). */
export function encryptMedia(plaintext: Uint8Array, aad: Uint8Array): EncryptMediaResult {
  const key = x25519.utils.randomSecretKey();
  return { key, data: aeadSeal(key, plaintext, aad) };
}

/** Decrypt downloaded media bytes (`nonce(12) || ct+tag`) with the media key. */
export function decryptMedia(
  data: Uint8Array,
  key: Uint8Array,
  aad: Uint8Array,
): Uint8Array {
  return aeadOpen(key, data, aad);
}

// --- key-transfer envelope (mirrors v12.l0) ---------------------------------
// Used for device-to-device identity key migration. Unlike chat messages this
// uses an EPHEMERAL sender key (not the static identity), so the envelope
// carries `senderEphemeralPubB64`.

/** `kz1`-style transfer envelope used by `key-transfer/sessions/{id}/upload`. */
export interface TransferEnvelope {
  v: number;
  alg: "X25519-HKDF-SHA256+CHACHA20-POLY1305" | string;
  senderEphemeralPubB64: string;
  saltB64: string;
  aadB64: string;
  ctB64: string;
  kid: string;
  publicKeyB64: string;
}

/**
 * Seal a payload to a recipient's transfer public key using an ephemeral
 * X25519 key + HKDF-SHA256 + ChaCha20-Poly1305 (old-device upload side).
 *
 * @param identityKid       kid of the identity key being transferred.
 * @param identityPublicKeyB64  public key being transferred (echoed in envelope).
 */
export function sealTransferEnvelope(params: {
  plaintext: Uint8Array;
  recipientTransferPublicKeyB64: string;
  info: Uint8Array;
  identityKid: string;
  identityPublicKeyB64: string;
}): TransferEnvelope {
  const ephPriv = x25519.utils.randomSecretKey();
  const ephPub = x25519.getPublicKey(ephPriv);
  const salt = x25519.utils.randomSecretKey();
  const recipientPub = b64.decode(params.recipientTransferPublicKeyB64);
  const wrapKey = deriveKey(ephPriv, recipientPub, salt, params.info);
  const ct = aeadSeal(wrapKey, params.plaintext, params.info);
  return {
    v: 1,
    alg: WRAP_ALG,
    senderEphemeralPubB64: b64.encode(ephPub),
    saltB64: b64.encode(salt),
    aadB64: b64.encode(params.info),
    ctB64: b64.encode(ct),
    kid: params.identityKid,
    publicKeyB64: params.identityPublicKeyB64,
  };
}

/** Open a transfer envelope with the new device's transfer private key. */
export function openTransferEnvelope(
  envelope: TransferEnvelope,
  transferPrivateKey: Uint8Array,
): Uint8Array {
  const ephPub = b64.decode(envelope.senderEphemeralPubB64);
  const info = b64.decode(envelope.aadB64);
  const wrapKey = deriveKey(
    transferPrivateKey,
    ephPub,
    b64.decode(envelope.saltB64),
    info,
  );
  return aeadOpen(wrapKey, b64.decode(envelope.ctB64), info);
}

export interface DecryptTextParams {
  conversationId: string;
  messageId: string;
  senderUid: string;
  contentType?: string;
  envelope: MessageEnvelope;
  /** The wrapped-key entry addressed to me (matched by uid+kid). */
  myWrappedKey: WrappedKey;
  /** The sender's X25519 public key, base64 (standard). */
  senderPublicKeyB64: string;
  identity: IdentityKeyPair;
}

/** Decrypt a text message (mirrors `hz1.d` + `hz1.l`). */
export function decryptTextMessage(p: DecryptTextParams): string {
  if (p.envelope.v !== 1) {
    throw new Error(`Unsupported text envelope version: ${p.envelope.v}`);
  }
  if (p.envelope.alg && p.envelope.alg !== CONTENT_ALG) {
    throw new Error(`Unexpected text algorithm: ${p.envelope.alg}`);
  }
  const contentType = p.contentType ?? "text/plain";

  // 1) unwrap the content key with static-static ECDH (my priv × sender pub)
  const senderPub = b64.decode(p.senderPublicKeyB64);
  const wrapAad = infoBytes(
    p.conversationId,
    "media-key",
    p.senderUid,
    "application/octet-stream",
    1,
  );
  const wrapKey = deriveKey(
    p.identity.privateKey,
    senderPub,
    b64.decode(p.myWrappedKey.saltB64),
    wrapAad,
  );
  const contentKey = aeadOpen(
    wrapKey,
    b64.decode(p.myWrappedKey.wrappedB64),
    wrapAad,
  );

  // 2) open the content
  const contentAad = infoBytes(
    p.conversationId,
    p.messageId,
    p.senderUid,
    contentType,
    1,
  );
  const plaintext = aeadOpen(
    contentKey,
    b64.decode(p.envelope.combinedB64),
    contentAad,
  );
  return dec.decode(plaintext);
}
