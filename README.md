# setlog-unofficial

비공식 **setlog** API 클라이언트 (TypeScript). `setlog_1.0_APKPure.apk` 디컴파일 분석 기반.
전체 분석 노트는 [`API_NOTES.md`](./API_NOTES.md) 참고.

> ⚠️ 비공식 클라이언트입니다. 본인 계정/데이터에 대해서만, 서비스 약관을 준수하여 사용하세요.

## 설치 / 빌드

```bash
npm install
npm run typecheck   # 타입 검사
npm run build       # dist/ 로 컴파일
```

## CLI (만능 테스트 도구)

빌드 후 `node dist/cli.js <command>` 로 모든 기능을 실행할 수 있습니다. 자격증명은
`.secrets/`(토큰·신원키) 또는 `$SETLOG_TOKEN`/`$SETLOG_IDENTITY_PRIV`에서 자동 로드.

```bash
node dist/cli.js login you@example.com         # 백업이메일 OTP 발송
node dist/cli.js verify you@example.com 123456 # 로그인 → 세션 저장
node dist/cli.js key-transfer 88158868         # 폰에서 신원키 가져오기(승인 필요)

node dist/cli.js whoami
node dist/cli.js collections                    # 컬렉션 목록(id/name/pin)
node dist/cli.js messages <convId> --decrypt    # 메시지 조회 + 복호화 + 캡션

node dist/cli.js send-text  <convId> "안녕"
node dist/cli.js send-media <convId> photo.png --caption "캡션!"   # 캡션 첨부 전송
node dist/cli.js edit-caption <convId> <msgId> "수정된 캡션"        # 캡션 수정
node dist/cli.js get-media  <convId> <msgId> out.png              # 다운로드+복호화

node dist/cli.js react   <convId> <msgId> "❤️"
node dist/cli.js typing  <convId>
node dist/cli.js delete  <convId> <msgId>
node dist/cli.js delete-all <convId> --keep <keepId>
node dist/cli.js watch   <convId> --decrypt      # 폴링 실시간 수신
```

Node 18+ (전역 `fetch` 사용). 그 이하 버전은 `new SetlogClient({ fetch })` 로 fetch 주입.

## 빠른 시작

```ts
import { SetlogClient } from "setlog-unofficial";

const client = new SetlogClient();

// 1) Google 로그인 (단말/브라우저에서 받은 Google ID 토큰 필요)
const res = await client.auth.loginWithGoogle({
  idToken: "<google id token>",
  googleUserId: "...",
  nonce: "...",
});
if (res.status === "ok") {
  console.log("token:", client.token);      // 이후 요청에 jwt-key 로 자동 첨부
}

// 2) 또는 백업 이메일 OTP 로그인 (스크립트에서 쉬움)
await client.auth.backupEmailLoginStart("you@example.com");
const user = await client.auth.backupEmailLoginVerify("you@example.com", "123456");

// 3) 인증 후
const me = await client.user.getProfile();
const someone = await client.user.getUserFromPin("ABCD12");
await client.user.updateProfile({ name: "새이름", tintColor: "#FF5733" });
```

세션 복원:

```ts
const client = new SetlogClient({ token: savedJwt });
```

## 동작 원리 (검증됨)

- **Base URL**: `https://j6x2txqgbb.execute-api.us-east-1.amazonaws.com/prod/`
- 모든 요청 헤더:
  - `x-api-key: 7CApGFkQd122Q4lmBcA7S5YhU2ZKl6Mp1qsHv1Gt` (앱 고정 키)
  - `jwt-key: <user.token>` (로그인 후)
- GET=쿼리, POST/PUT/PATCH=JSON 본문. 응답은 JSON.
- 라이브 검증: api-key 없이 요청 시 `{"message":"Forbidden"}`, api-key만 있고 토큰 없으면 `401 {"message":"Authorization token is required"}`.

## 현재 구현 범위

| 영역 | 메서드 |
|------|--------|
| `client.auth` | `loginWithGoogle`, `backupEmailLoginStart/Verify`, `backupEmailStart/Verify`, 패스키 4종 |
| `client.user` | `getProfile`, `updateProfile`, `getUserFromPin`, `deleteAccount`, 알림 토큰 add/remove, updateUserName/AvatarUrl/TintColor |
| `client.chat` | `listConversations`, `getOrCreateConversation`, `getMessages`, `sendMessage`, `editMediaCaption`, `reportMessage`, `markRead`, `save`, (소켓) `typing`/`sendReaction`/`updateReadTimestamp`/`deleteMessage` |
| `client.chat` (E2E 고수준) | `sendText`, `sendMedia`(+`caption`), `decryptText`, `decryptMediaMessage`, `watchMessages`, `recipientsFrom` — `client.useIdentity(identity, userId)` 후 사용 |
| `client.collections` | `list`, `create`, `fromPin`, `join`, `leave`, `delete`, `messageDaysInMonth` |
| `client.media` | `getUploadUrl`, `upload`, `download`, `downloadUrl` (presigned S3 PUT/GET) |
| `client.keyTransfer` | `startClaim`, `waitAndImport`, `complete` (신기기: 폰 키 가져오기) + `createSession`/`getSession`/`getPayload`/`claim`/`uploadEnvelope` |
| `client.socket()` | 실시간 WebSocket 채널 (연결/송신/이벤트) |
| crypto | `generateIdentityKeyPair`, `encryptTextMessage`/`decryptTextMessage`, `encryptMedia`/`decryptMedia`, `wrapKeyForRecipients`/`unwrapKey` |

### 실시간 채팅 예시

```ts
const sock = client.socket();          // 로그인 후
sock.on("message", (frame) => console.log("수신:", frame));
sock.connect();

const convs = await client.chat.listConversations();
client.chat.typing(convs[0].id, true);
await client.chat.markRead(convs[0].id, [convs[0].messages.at(-1)!.id]);
```

### 메시지 복호화 예시 (E2E)

```ts
import { decryptTextMessage } from "setlog-unofficial";

// 내 X25519 신원키는 직접 보관/등록 (auth/updatePublicKey)
const msg = conv.messages.at(-1)!;
const myKey = msg.keys.find(k => k.uid === myUserId && k.kid === myIdentity.kid)!;
const sender = conv.participants.find(p => p.userId === msg.senderId)!;
const text = decryptTextMessage({
  conversationId: conv.id, messageId: msg.id, senderUid: msg.senderId,
  contentType: msg.contentType, envelope: msg.envelope!,
  myWrappedKey: myKey, senderPublicKeyB64: sender.publicKey!, identity: myIdentity,
});
```

> 암호화 스펙 전문은 [`API_NOTES.md` §7.4](./API_NOTES.md) 참고.

### 고수준 메시지 송수신 (E2E 자동 처리)

```ts
import { identityFromPrivateKey } from "setlog-unofficial";

// 신원키 로드 (key-transfer로 받은 실제 개인키)
const identity = identityFromPrivateKey(myPrivateKeyBytes);
client.useIdentity(identity, myUserId);

// 텍스트/사진 전송 — 암호화·업로드·키 래핑·게시까지 자동
await client.chat.sendText(convId, "안녕!", { recipients: client.chat.recipientsFrom(conv.participants) });
await client.chat.sendMedia(convId, pngBytes, "image/png", { recipients: client.chat.recipientsFrom(conv.participants) });

// 수신 메시지 복호화
const msgs = await client.chat.getMessages(convId);
const text  = client.chat.decryptText(msgs[0]);                 // 텍스트
const bytes = await client.chat.decryptMediaMessage(msgs[1]);   // 미디어(다운로드+복호화)
```

### 다른 기기(폰)에서 신원키 가져오기 (key-transfer)

```ts
// 폰에서 "다른 기기로 전송" → 8자리 코드
const { sessionId, ephemeral } = await client.keyTransfer.startClaim("88158868", KeyTransferApi.defaultDevice());
// 폰에서 승인하면 자동으로 받아서 복호화
const { identity } = await client.keyTransfer.waitAndImport(sessionId, ephemeral);
await client.keyTransfer.complete(sessionId, { importedKid: identity.kid });
client.useIdentity(identity, myUserId); // 이제 폰과 동일한 키로 송수신
```

> 모든 흐름이 실서버로 검증됨: 우리가 보낸 사진이 공식 iOS 앱에서 정상 복호화되고, iOS가 보낸 메시지도 복호화됨. 상세는 [`API_NOTES.md` §10](./API_NOTES.md).

## 로드맵 (순서대로 확장)

- [x] 전송 계층 + 인증 + 유저
- [x] 채팅 (`chat/*`) + 실시간 소켓 + E2E 암호화
- [x] 컬렉션 / 미디어 (`collections/*`, `media/getUploadURL`, 미디어 암복호화)
- [x] key-transfer (기기 간 키 이전) + `auth/diagnostics`
- [x] `set`/`log`/`sync`/`post`/`notification` 검증 → REST 엔드포인트 아님(노이즈)으로 확정

**전체 API 표면 매핑 완료.** 남은 건 라이브 토큰으로 바이트 호환성 검증 (`API_NOTES.md` §10).

## 파일 구조

```
src/
  http.ts    전송 계층 (base URL, 헤더, GET/POST, 에러)
  types.ts   User 모델 + 파서 (앱의 it2.j 매핑)
  auth.ts    auth/* 엔드포인트
  user.ts    user/* 엔드포인트
  chat.ts        chat/* 엔드포인트 + 소켓 액션 + Conversation/Message 모델
  collections.ts collections/* 엔드포인트 (대화 모델 재사용)
  media.ts       media/getUploadURL + presigned 업/다운로드
  socket.ts      실시간 WebSocket 클라이언트 (qq0)
  crypto.ts      E2E 암호화 (X25519/HKDF-SHA256/ChaCha20-Poly1305, 텍스트+미디어)
  index.ts   SetlogClient 진입점
examples/
  login.ts   OTP 로그인 + 프로필 조회 예제
```
