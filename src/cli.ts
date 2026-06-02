#!/usr/bin/env node
/**
 * setlog-cli — an all-in-one CLI to exercise every feature of the unofficial client.
 *
 * Config resolution (token + identity):
 *   token:    $SETLOG_TOKEN  ->  .secrets/cli.json.token  ->  .secrets/setlog_session.json.token
 *   identity: $SETLOG_IDENTITY_PRIV (b64)  ->  .secrets/cli.json.identityPrivB64  ->  .secrets/setlog_identity.json.privB64
 *   userId:   .secrets/cli.json.userId  ->  .secrets/setlog_session.json.userId
 *
 * Usage: node dist/cli.js <command> [args] [--flags]
 *   help
 *   login <email>                       send a backup-email OTP
 *   verify <email> <code>               verify OTP, save token+userId
 *   whoami                              show current session/identity
 *   profile                             GET user/profile
 *   conversations                       list chat conversations
 *   collections                         list collections (id, name, pin, #participants)
 *   messages <convId> [--limit N] [--decrypt]
 *   send-text <convId> <text> [--type chat|collection]
 *   send-media <convId> <file> [--caption "..."] [--type ...] [--mime ...]
 *   edit-caption <convId> <msgId> <text>
 *   get-media <convId> <msgId> <outFile>   download + decrypt a media message
 *   react <convId> <msgId> <text> [--id ID]
 *   typing <convId> [--off]
 *   mark-read <convId> <msgId,...>
 *   delete <convId> <msgId>
 *   delete-all <convId> [--keep id1,id2]
 *   watch <convId> [--decrypt] [--interval MS]
 *   key-transfer <8-digit-code>         import identity key from the phone
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { basename, extname } from "node:path";
import {
  SetlogClient,
  KeyTransferApi,
  identityFromPrivateKey,
  type IdentityKeyPair,
} from "./index.js";

const SECRETS = ".secrets";
const CLI_CFG = `${SECRETS}/cli.json`;

// ---- arg parsing -----------------------------------------------------------
const argv = process.argv.slice(2);
const cmd = argv[0];
const positional: string[] = [];
const flags: Record<string, string | boolean> = {};
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith("--")) {
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) { flags[key] = next; i++; }
    else flags[key] = true;
  } else positional.push(a);
}

// ---- config ----------------------------------------------------------------
function readJson(path: string): any { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return undefined; } }
function loadCfg() {
  const cli = readJson(CLI_CFG) ?? {};
  const sess = readJson(`${SECRETS}/setlog_session.json`) ?? {};
  const idf = readJson(`${SECRETS}/setlog_identity.json`) ?? {};
  return {
    token: process.env.SETLOG_TOKEN ?? cli.token ?? sess.token,
    userId: cli.userId ?? sess.userId,
    identityPrivB64: process.env.SETLOG_IDENTITY_PRIV ?? cli.identityPrivB64 ?? idf.privB64,
  };
}
function saveCli(patch: Record<string, unknown>) {
  if (!existsSync(SECRETS)) mkdirSync(SECRETS, { recursive: true });
  const cur = readJson(CLI_CFG) ?? {};
  writeFileSync(CLI_CFG, JSON.stringify({ ...cur, ...patch }, null, 2));
}

function makeClient(needIdentity = false): { client: SetlogClient; cfg: ReturnType<typeof loadCfg> } {
  const cfg = loadCfg();
  if (!cfg.token) die("No token. Run: cli login <email> then cli verify <email> <code>");
  const client = new SetlogClient({ token: cfg.token });
  if (cfg.identityPrivB64 && cfg.userId) {
    const id = identityFromPrivateKey(new Uint8Array(Buffer.from(cfg.identityPrivB64, "base64")));
    client.useIdentity(id, cfg.userId);
  } else if (needIdentity) {
    die("This command needs an identity key + userId (run `key-transfer` or ensure .secrets has them).");
  }
  return { client, cfg };
}

function die(msg: string): never { console.error("✖ " + msg); process.exit(1); }
function out(obj: unknown) { console.log(typeof obj === "string" ? obj : JSON.stringify(obj, null, 2)); }
const MIME: Record<string, string> = { jpg:"image/jpeg", jpeg:"image/jpeg", png:"image/png", gif:"image/gif", webp:"image/webp", mp4:"video/mp4", mov:"video/quicktime", heic:"image/heic" };

// resolve recipients (participants' pubkeys) for a conversation/collection
async function resolveRecipients(client: SetlogClient, convId: string) {
  try {
    const cols = await client.collections.list();
    const c = cols.find((x) => x.id === convId);
    if (c) return client.chat.recipientsFrom(c.participants);
  } catch {}
  try {
    const convs = await client.chat.listConversations();
    const c = convs.find((x) => x.id === convId);
    if (c) return client.chat.recipientsFrom(c.participants);
  } catch {}
  return client.chat.recipientsFrom([]); // just me
}

// ---- commands --------------------------------------------------------------
async function main() {
  switch (cmd) {
    case undefined:
    case "help": return out(HELP);

    case "login": {
      const email = positional[0] ?? die("usage: login <email>");
      const r = await new SetlogClient().auth.backupEmailLoginStart(email);
      saveCli({ pendingEmail: email });
      return out({ sent: true, server: r });
    }
    case "verify": {
      // `verify <email> <code>` or `verify <code>` (uses pendingEmail from login)
      const em = positional[1] ? positional[0] : readJson(CLI_CFG)?.pendingEmail;
      const cd = positional[1] ? positional[1] : positional[0];
      if (!em || !cd) die("usage: verify <email> <code>  (or: verify <code> after login)");
      const client = new SetlogClient();
      const user = await client.auth.backupEmailLoginVerify(em, cd);
      saveCli({ token: client.token, userId: user.userId });
      return out({ loggedIn: true, userId: user.userId, name: user.name, kid: user.kid, tokenSaved: true });
    }
    case "whoami": {
      const cfg = loadCfg();
      let kid: string | undefined;
      if (cfg.identityPrivB64) kid = identityFromPrivateKey(new Uint8Array(Buffer.from(cfg.identityPrivB64, "base64"))).kid;
      return out({ hasToken: !!cfg.token, userId: cfg.userId, hasIdentity: !!cfg.identityPrivB64, identityKid: kid });
    }
    case "profile": {
      const { client } = makeClient();
      return out(await client.user.getProfile());
    }
    case "conversations": {
      const { client } = makeClient();
      const cs = await client.chat.listConversations();
      return out(cs.map((c) => ({ id: c.id, name: c.name, participants: c.participants.length, unread: c.unreadCount })));
    }
    case "collections": {
      const { client } = makeClient();
      const cs = await client.collections.list();
      return out(cs.map((c) => ({ id: c.id, name: c.name, pin: c.raw.pin, participants: c.participants.length })));
    }
    case "messages": {
      const convId = positional[0] ?? die("usage: messages <convId> [--limit N] [--decrypt]");
      const { client } = makeClient();
      let msgs = await client.chat.getMessages(convId, 0);
      if (flags.limit) msgs = msgs.slice(-Number(flags.limit));
      const rows = [];
      for (const m of msgs) {
        const row: any = { id: m.id, sender: m.senderId.slice(0, 8), kind: m.media[0]?.mimeType ?? (m.envelope ? "text" : "?"), ts: m.timestamp };
        const cap = m.media[0]?.captions as any[] | undefined;
        if (cap?.[0]?.text) row.caption = cap[0].text;
        if (flags.decrypt) {
          try {
            if (m.envelope && !m.media.length) row.text = client.chat.decryptText(m);
            else if (m.media.length) row.media = `<${(await client.chat.decryptMediaMessage(m)).length} bytes decrypted>`;
          } catch (e: any) { row.decryptError = e.message; }
        }
        rows.push(row);
      }
      return out(rows);
    }
    case "send-text": {
      const convId = positional[0] ?? die("usage: send-text <convId> <text>");
      const text = positional.slice(1).join(" ") || die("missing text");
      const { client } = makeClient(true);
      const recipients = await resolveRecipients(client, convId);
      return out(await client.chat.sendText(convId, text, { recipients, type: (flags.type as any) ?? "collection" }));
    }
    case "send-media": {
      const convId = positional[0] ?? die("usage: send-media <convId> <file> [--caption ...]");
      const file = positional[1] ?? die("missing file path");
      const { client } = makeClient(true);
      const bytes = new Uint8Array(readFileSync(file));
      const mime = (flags.mime as string) ?? MIME[extname(file).slice(1).toLowerCase()] ?? "application/octet-stream";
      const recipients = await resolveRecipients(client, convId);
      const res = await client.chat.sendMedia(convId, bytes, mime, {
        recipients, type: (flags.type as any) ?? "collection",
        caption: typeof flags.caption === "string" ? flags.caption : undefined,
      });
      return out({ ...res, file: basename(file), mime, caption: flags.caption ?? null });
    }
    case "edit-caption": {
      const [convId, msgId, ...rest] = positional;
      if (!convId || !msgId || !rest.length) die("usage: edit-caption <convId> <msgId> <text>");
      const { client } = makeClient();
      return out(await client.chat.editMediaCaption(convId, msgId, rest.join(" ")));
    }
    case "get-media": {
      const [convId, msgId, outFile] = positional;
      if (!convId || !msgId || !outFile) die("usage: get-media <convId> <msgId> <outFile>");
      const { client } = makeClient(true);
      const msgs = await client.chat.getMessages(convId, 0);
      const m = msgs.find((x) => x.id === msgId) ?? die("message not found");
      const bytes = await client.chat.decryptMediaMessage(m);
      writeFileSync(outFile, bytes);
      return out({ saved: outFile, bytes: bytes.length, mime: m.media[0]?.mimeType });
    }
    case "react": {
      const [convId, msgId, text] = positional;
      if (!convId || !msgId || !text) die("usage: react <convId> <msgId> <text>");
      const { client } = makeClient();
      const sock = client.socket({ autoReconnect: false });
      await new Promise<void>((res, rej) => { sock.on("open", () => res()); sock.on("error", rej); sock.connect(); });
      client.chat.sendReaction(convId, msgId, { id: (flags.id as string) ?? Date.now().toString(), text });
      await new Promise((r) => setTimeout(r, 1500)); sock.close();
      return out({ reacted: text });
    }
    case "typing": {
      const convId = positional[0] ?? die("usage: typing <convId> [--off]");
      const { client } = makeClient();
      const sock = client.socket({ autoReconnect: false });
      await new Promise<void>((res, rej) => { sock.on("open", () => res()); sock.on("error", rej); sock.connect(); });
      client.chat.typing(convId, !flags.off);
      await new Promise((r) => setTimeout(r, 1500)); sock.close();
      return out({ typing: !flags.off });
    }
    case "mark-read": {
      const [convId, ids] = positional;
      if (!convId || !ids) die("usage: mark-read <convId> <msgId,msgId,...>");
      const { client } = makeClient();
      await client.chat.markRead(convId, ids.split(","));
      return out({ markedRead: ids.split(",").length });
    }
    case "delete": {
      const [convId, msgId] = positional;
      if (!convId || !msgId) die("usage: delete <convId> <msgId>");
      const { client } = makeClient();
      const sock = client.socket({ autoReconnect: false });
      await new Promise<void>((res, rej) => { sock.on("open", () => res()); sock.on("error", rej); sock.connect(); });
      client.chat.deleteMessage(convId, msgId);
      await new Promise((r) => setTimeout(r, 2500)); sock.close();
      return out({ deleted: msgId });
    }
    case "delete-all": {
      const convId = positional[0] ?? die("usage: delete-all <convId> [--keep id1,id2]");
      const keep = new Set(((flags.keep as string) ?? "").split(",").filter(Boolean));
      const { client } = makeClient();
      const msgs = (await client.chat.getMessages(convId, 0)).filter((m) => !keep.has(m.id));
      const sock = client.socket({ autoReconnect: false });
      await new Promise<void>((res, rej) => { sock.on("open", () => res()); sock.on("error", rej); sock.connect(); });
      for (const m of msgs) client.chat.deleteMessage(convId, m.id);
      await new Promise((r) => setTimeout(r, Math.max(3000, msgs.length * 120))); sock.close();
      const after = (await client.chat.getMessages(convId, 0)).filter((m) => !m.isDeleted);
      return out({ deleted: msgs.length, remaining: after.length });
    }
    case "watch": {
      const convId = positional[0] ?? die("usage: watch <convId> [--decrypt] [--interval MS]");
      const { client } = makeClient(!!flags.decrypt);
      console.log(`watching ${convId} (Ctrl-C to stop)...`);
      client.chat.watchMessages(convId, async (m) => {
        const base: any = { id: m.id.slice(0, 8), sender: m.senderId.slice(0, 8), kind: m.media[0]?.mimeType ?? "text" };
        if (flags.decrypt) { try { if (m.envelope && !m.media.length) base.text = client.chat.decryptText(m); } catch {} }
        console.log(new Date().toISOString(), JSON.stringify(base));
      }, { intervalMs: Number(flags.interval) || 4000 });
      await new Promise(() => {}); // run until killed
      return;
    }
    case "key-transfer": {
      const code = positional[0] ?? die("usage: key-transfer <8-digit-code>");
      const cfg = loadCfg();
      if (!cfg.token) die("login first");
      const client = new SetlogClient({ token: cfg.token });
      console.log("claiming with code...");
      const { sessionId, ephemeral } = await client.keyTransfer.startClaim(code, KeyTransferApi.defaultDevice());
      console.log(`session ${sessionId} — approve on your phone now...`);
      const { identity } = await client.keyTransfer.waitAndImport(sessionId, ephemeral);
      await client.keyTransfer.complete(sessionId, { importedKid: identity.kid });
      saveCli({ identityPrivB64: Buffer.from(identity.privateKey).toString("base64") });
      return out({ imported: true, kid: identity.kid, publicKey: identity.publicKeyB64 });
    }
    default: die(`unknown command: ${cmd}\n\n${HELP}`);
  }
}

const HELP = `setlog-cli — unofficial setlog client
commands:
  login <email>                      send backup-email OTP
  verify <email> <code>              verify OTP, save session
  whoami | profile
  conversations | collections
  messages <convId> [--limit N] [--decrypt]
  send-text <convId> <text> [--type chat|collection]
  send-media <convId> <file> [--caption "..."] [--mime m] [--type t]
  edit-caption <convId> <msgId> <text>
  get-media <convId> <msgId> <outFile>
  react <convId> <msgId> <text>
  typing <convId> [--off]
  mark-read <convId> <id,id,...>
  delete <convId> <msgId>
  delete-all <convId> [--keep id,id]
  watch <convId> [--decrypt] [--interval MS]
  key-transfer <8-digit-code>`;

main().catch((e) => { console.error("✖", e?.message ?? e); if (e?.body) console.error(e.body); process.exit(1); });
