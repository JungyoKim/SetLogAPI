/**
 * Example: send an (encrypted) photo to a conversation/collection.
 *
 * Verified end-to-end against the live server:
 *   encrypt → media/getUploadURL → S3 PUT → wrap media key → POST chat/{id}/message
 *
 * Identity key note
 * -----------------
 * Wrapping the media key needs an X25519 identity keypair whose private key you
 * control. Your real key lives in the phone's Keystore (not exportable). For a
 * standalone client either:
 *   - generate a fresh identity and register it via `auth/updatePublicKey`
 *     (account-wide change — other devices then need your new public key), or
 *   - import your phone key via the key-transfer flow.
 * For a quick self-test you can use a fresh ephemeral identity (the message will
 * appear in the channel but only THIS client can decrypt it).
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  SetlogClient,
  generateIdentityKeyPair,
  encryptMedia,
  mediaAad,
  wrapKeyForRecipients,
} from "../src/index.js";

const TOKEN = process.env.SETLOG_TOKEN!;
const CONVERSATION_ID = process.env.SETLOG_CONVERSATION_ID!;
const MY_USER_ID = process.env.SETLOG_USER_ID!;
const IMAGE_PATH = process.env.SETLOG_IMAGE ?? "./photo.jpg";

async function main() {
  const client = new SetlogClient({ token: TOKEN });
  const identity = generateIdentityKeyPair(); // ephemeral self-test identity
  const mime = "image/jpeg";
  const messageId = randomUUID().toUpperCase();
  const photo = new Uint8Array(readFileSync(IMAGE_PATH));

  // 1) encrypt (AAD binds conversation/message/sender/mime; sender = your userId)
  const aad = mediaAad(CONVERSATION_ID, messageId, MY_USER_ID, mime, 1);
  const { key: mediaKey, data } = encryptMedia(photo, aad);

  // 2) upload encrypted bytes to S3 via a presigned URL
  const ticket = await client.media.upload(data, mime, {
    region: "ap-northeast-2",
    encrypted: true,
  });

  // 3) wrap the media key for every participant (here: just yourself)
  const keys = wrapKeyForRecipients(mediaKey, CONVERSATION_ID, MY_USER_ID, identity, [
    { uid: MY_USER_ID, publicKeyB64: identity.publicKeyB64, kid: identity.kid },
  ]);

  // 4) post the message
  const res = await client.chat.sendMessage(CONVERSATION_ID, {
    type: "collection",
    conversationId: CONVERSATION_ID,
    messageId,
    contentType: mime,
    keys,
    media: { path: ticket.key, region: ticket.region, mimeType: mime, permission: "allow_saving" },
    mediaCipherV: 1,
  });
  console.log("sent:", res);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
