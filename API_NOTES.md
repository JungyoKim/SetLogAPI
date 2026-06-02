# setlog 비공식 API 분석 노트

> 출처: `setlog_1.0_APKPure.apk` (패키지 `com.newchat.setlog`) 디컴파일 분석.
> 코드는 R8/난독화 처리됨. 네트워크 계층은 `uf1`/`oe1`/`tf1` (jadx 기준).

## 1. 서버 / 전송 계층

| 항목 | 값 |
|------|----|
| **API Base URL** | `https://j6x2txqgbb.execute-api.us-east-1.amazonaws.com/prod/` (AWS API Gateway, us-east-1) |
| 미디어 다운로드 CDN | `https://dsly7y76dyfdl.cloudfront.net` (앱 설정 `download_base_url` 로 덮어쓸 수 있음) |
| 초대 링크 | `https://setlog.kr/invite/{code}` |
| HTTP 클라이언트 | OkHttp (로그 태그 `HaiRequest`) |
| 타임아웃 | 일반 30s, 외부 절대 URL 요청 180s |
| Content-Type | `application/json; charset=utf-8` |

요청 경로가 절대 URL이면 그대로 쓰고, 상대 경로면 Base URL에 이어붙임 (선행 `/` 제거).

## 2. 인증 헤더 (모든 요청)

```
Content-Type: application/json
x-api-key:    7CApGFkQd122Q4lmBcA7S5YhU2ZKl6Mp1qsHv1Gt   # 앱에 하드코딩된 고정 키
jwt-key:      <JWT>                                       # 로그인 응답의 user.token (있을 때만)
```

- 인증 토큰 헤더 이름은 `Authorization` 이 아니라 **`jwt-key`** 다.
- 토큰은 로그인 응답 `user.token` 필드. 앱은 세션 객체(`e43.token`)에 저장하고 매 요청에 자동 첨부.

## 3. 메서드 규칙

- `GET`  : 쿼리 파라미터 = `map` (URL 쿼리스트링으로 붙음), 본문 없음.
- `POST` / `PUT` / `PATCH` : `map` 을 JSON 객체로 직렬화해 본문 전송.
- 응답은 항상 JSON 객체. 실패 시 본문의 `message` / `error` / `detail` 중 하나가 에러 메시지, HTTP status 코드 동봉.

## 4. 인증 플로우

### 4.1 Google 로그인  — `POST auth/loginWithGoogle`
요청 본문:
```json
{
  "idToken":      "<google id token>",
  "googleUserId": "...",
  "nonce":        "...",
  "name":         "...",
  "lastName":     "...",
  "region":       "...",
  "language":     "...",
  "timezone":     "...",
  "publicKey":    "...",
  "avatarUrl":    "...",
  "email":        "..."
}
```
응답:
- `status == "needs_onboarding"` → 온보딩 필요
- 그 외 → `{ "user": { ...User } }` (아래 User 스키마, `token` 포함)

### 4.2 패스키 / WebAuthn
- `POST auth/generateRegistrationOptions`  (본문: `{ "userId": ... }`)
- `POST auth/verifyRegistrationResponse`
- `POST auth/verifyAuthenticationResponse`
- `POST auth/updatePublicKey`

### 4.3 백업 이메일 로그인 (OTP)
- `POST auth/backup-email/start`         — 가입 계정에 이메일 인증 시작
- `POST auth/backup-email/verify`
- `POST auth/backup-email/login/start`   — 이메일로 로그인 코드 발송
- `POST auth/backup-email/login/verify`  — 코드 검증 → user/token 반환

### 4.4 기타
- `auth/diagnostics`

## 5. 엔드포인트 인벤토리

> 메서드는 분석으로 확인된 것 위주. 표시 없는 항목은 경로만 확정, 메서드/본문 추가 확인 필요.

### user
| 경로 | 메서드 | 비고 |
|------|--------|------|
| `user/profile` | GET/POST | 프로필 조회/수정 |
| `user/userFromPin` | - | PIN으로 유저 조회 |
| `user/updateUserName` | POST | |
| `user/updateAvatarUrl` | POST | |
| `user/updateTintColor` | POST | |
| `user/addNotificationToken` | POST | 푸시 토큰 등록 |
| `user/removeNotificationToken` | POST | |
| `user/deleteAccount` | POST | 계정 삭제 |

### chat
| 경로 | 비고 |
|------|------|
| `chat/conversations` | 대화 목록 |
| `chat/conversation` | 단일 대화 |
| `chat/message/save` | 메시지 전송/저장 |
| `chat/message/markRead` | 읽음 처리 |
| `chat/message/editMediaCaption` | 미디어 캡션 수정 |

### collections
| 경로 | 비고 |
|------|------|
| `collections` | 컬렉션 목록/생성 |
| `collections/collectionFromPin` | PIN으로 컬렉션 조회 |

### media
| 경로 | 비고 |
|------|------|
| `media/getUploadURL` | S3 presigned 업로드 URL 발급 (추정) |

### key-transfer (기기 간 키 이전)
| 경로 | 비고 |
|------|------|
| `key-transfer/sessions` | 세션 생성 |
| `key-transfer/sessions/claim` | 세션 클레임 |

### 기타 (경로만 확인)
`reactions`, `notification`, `set`, `log`, `post`, `sync`, `invite`

## 6. User 스키마 (로그인/프로필 응답의 `user` 객체)

| JSON 키 | 타입 | 비고 |
|---------|------|------|
| `userId` | string | |
| `name` | string | 기본값 `"setlog"` |
| `lastName` | string | |
| `avatarUrl` | string | |
| `publicKey` | string | 패스키 공개키 |
| `kid` | string | key id |
| `pin` | string | 공유용 PIN |
| `token` | string | **JWT — `jwt-key` 헤더에 사용** |
| `deviceToken` | string | |
| `region` | string | |
| `language` | string | |
| `timezone` | string | |
| `backupEmail` | string | |
| `backupEmailVerified` | bool | |
| `backupEmailEnabled` | bool | |
| `pushFrequency` | int | |
| `score` | int | |
| `friendRequestsCount` | int | |
| `unreadCount` | int | |
| `conversations` | array | `[{ id, unreadCount }]` |
| `tintColor` | string | |

## 7. 채팅 (실시간 + E2E 암호화)

### 7.1 전송 구조 (라이브 확정)
- **메시지 본문**: 항상 **REST** — 전송 `POST chat/{id}/message`, 조회 `GET chat/{id}/messages`. E2E 암호화(7.4).
- **메시지 전달(알림)**: **FCM 푸시** (`SetlogFirebaseMessagingService`). 푸시 페이로드는 메타데이터만 (`messageId, conversationId, senderId, senderName, conversationName, title, body`) → 앱이 푸시 받고 `getMessages`로 본문 조회.
- **WebSocket(`qq0`)**: 실시간 **presence/영수증 전용** (typing, readBy, savedBy, reactions, markRead/Saved, deleteMessage). **메시지 전달은 안 함** — 소켓 연결 상태에서 폰이 메시지를 보내도 프레임 0개로 확인됨.
- 헤드리스 클라이언트 수신: FCM 미등록 환경에선 `getMessages` **폴링**이 현실적 (`chat.watchMessages` 제공).

### 7.2 WebSocket (`qq0`)
| 항목 | 값 |
|------|----|
| URL | `wss://xxjbti8645.execute-api.us-east-1.amazonaws.com/production/` |
| 핸드셰이크 헤더 | `jwt-key: <token>` |
| 핑 간격 | 90s |
| 송신 프레임 | `{ "action": <string>, "data": <object> }` |
| 재연결 | 지수 백오프 (1s→최대 60s, attempt 5에서 캡) |

**송신 액션**: `typing`, `sendReaction`, `markRead`, `markSaved`, `readBy`, `savedBy`, `updateReadTimestamp`, `clear`, `deleteMessage`.

- `sendReaction` data: `{conversationId, messageId, id, text, factor?, scale?, rotation?, location?}` (location 문자열 `"{lat, lng}"`).
- `updateReadTimestamp` data: `{conversationId, conversationType: "chat"|"collection"}`.

### 7.3 채팅 REST
| 경로 | 메서드 | 본문 | 응답 |
|------|--------|------|------|
| `chat/conversations` | GET | — | `{conversations:[Conversation]}` |
| `chat/conversation` | POST | `{participantUIDs:[...]}` | `{conversation:Conversation}` (조회 또는 생성) |
| `chat/{conversationId}/message` | POST | st1.R 메시지맵 (type, messageId, contentType, keys[], envelope?, media{...}, mediaCipherV) | **메시지 전송** → `{success, messageId}` |
| `chat/{conversationId}/messages` | GET | `{sinceTimestamp, sinceId}` | **메시지 히스토리** → `{messages:[...]}` |
| `chat/message/markRead` | POST | `{conversationId, messageIds:[...]}` | — |
| `chat/message/save` | POST | `{conversationId, messageId}` | 메시지 저장(북마크) |
| `chat/message/editMediaCaption` | POST | `{conversationId, messageId, captionText}` | `{message}` (서버가 `editedAt` 기록) |
| `message/report` | POST | `{collectionId, messageId}` | 신고 |

**Conversation (`wf0`)**: `id, name, participants[User], messages[Message], unreadCount, unreadDMCount, unreadMediaCount, unreadUserIdentifiers[], streakCount, streakUpdateTimestamp, createdTimestamp, updatedTimestamp, lastReadTimestamp, typing, pinned, pinnedLocation, recentReactions[]`. (메시지 배열 키가 없으면 `lastestMessage`(서버 오타) 사용.)

**Message (`a02`)**: `id, conversationId, senderId, senderName, parentId, type, contentType, timestamp, envelope, keys[], media[], mediaCipherV, isDeleted, isLocal, reactions[], readBy[], savedBy[], replies[]`.

**캡션** (`fz1`): 미디어 메시지의 `media.captions[] = [{ text, translation:"{x, y}", style }]`. **평문**(E2E 암호화 아님). 전송 시 `media.captions`에 포함하거나, 사후 `chat/message/editMediaCaption {captionText}`로 수정 (라이브 검증됨).

### 7.4 E2E 암호화 스펙 (검증된 라운드트립)

신원키는 **X25519** 키쌍. `kid = base64url(sha256(pub)[:16])`.

**AAD/info 빌더** `g(conv, msg, sender, type, v)`:
```
"msg:enc:v{v}|conv:{conv}|msg:{msg}|sender:{sender}|type:{type}"   (UTF-8)
```

**본문 암호화** (메시지당):
1. `contentKey` = 랜덤 32바이트
2. `aad = g(conversationId, messageId, senderUid, contentType||"text/plain", 1)`
3. `combined = ChaCha20Poly1305(contentKey, nonce=rand12, aad).seal(plaintext)` → `nonce(12)||ct||tag`
4. `envelope = { v:1, alg:"CHACHA20-POLY1305", aadB64:b64(aad), combinedB64:b64(combined) }`

**콘텐츠 키 래핑** (수신자별, `keys[]`):
- `wrapAad = g(conversationId, "media-key", senderUid, "application/octet-stream", 1)` ← msg 슬롯에 리터럴 `"media-key"`
- 각 참가자(보통 발신자 본인 포함)에 대해:
  - `shared = X25519(senderIdentityPriv, recipientPub)`  ← **정적-정적 ECDH**
  - `wrapKey = HKDF-SHA256(ikm=shared, salt=rand32, info=wrapAad, len=32)`
  - `wrapped = ChaCha20Poly1305(wrapKey, nonce=rand12, wrapAad).seal(contentKey)`
  - `c12 = { uid, kid:(recipient.kid ?? base64url(sha256(pub)[:16])), v:1, alg:"X25519-HKDF-SHA256+CHACHA20-POLY1305", saltB64:b64(salt), wrappedB64:b64(wrapped) }`

**복호화**: 내 `c12`를 (uid+kid)로 찾고, `shared = X25519(myPriv, senderPub)` (동일 공유키) → wrapKey 유도 → contentKey 언래핑 → 본문 복호화.

**미디어**: 별도 랜덤 키로 스트림 ChaCha20Poly1305(`nonce(12)` 선두), `mediaCipherV>=2`면 aad = `g("media-v2","shared-media",sender,mime,cipherV)`. 키 래핑은 위와 동일. 암호문은 S3 업로드(`media/getUploadURL`) → CloudFront 다운로드.

> ⚠️ 비공식 클라이언트는 자체 X25519 신원키쌍을 생성하고 `publicKey`(b64)+`kid`를 로그인/`auth/updatePublicKey`로 등록해야 메시지를 주고받을 수 있음.

## 8. 컬렉션 + 미디어

### 8.1 컬렉션 (`mn2`) — 대화(`wf0`) 모델 재사용
| 경로 | 메서드 | 본문/쿼리 | 비고 |
|------|--------|-----------|------|
| `collections` | GET | — | 내 컬렉션 목록 `{collections:[...]}` |
| `collections` | POST | `{participantUIDs, name, maxParticipants}` | 생성 |
| `collections/collectionFromPin` | POST | `{pin}` | PIN 조회 → `{collection}` |
| `collections/{id}/join` | POST | — | 참여 |
| `collections/{id}/leave` | POST | — | 나가기 |
| `collections/{id}` | DELETE | — | 삭제 |
| `collection/{id}/messageDaysInMonth` | GET | `{year, month, timeZone?}` | 달력용 `{days:[...]}` |

### 8.2 미디어 (`i8` / `xf1`)
1. `POST media/getUploadURL` 본문 `{ contentType, region, encrypted }`
   - 채팅 미디어: `region:"ap-northeast-2", encrypted:true`
   - 아바타: `region:(국가 US?"us-east-1":"ap-northeast-2"), encrypted:false`
   - 응답: `{ uploadUrl|url, region, key }` (람다 프록시면 `body` 문자열에 감싸져 옴 → 재파싱)
2. `PUT {uploadUrl}` 헤더 `Content-Type: <mime>`, 본문 = (암호화된) 파일 바이트. **인증 헤더 없음** (presigned).
3. 메시지 `media.path = key`. 다운로드는 `GET (CloudFront base + path)`.

### 8.3 미디어 암호화 (검증된 라운드트립)
- 미디어 키 = 랜덤 32바이트, `nonce(12)||ct||tag` 형식 ChaCha20-Poly1305.
- AAD: `cipherV>=2` → `g("media-v2","shared-media",sender,mime,cipherV)`, 아니면 `g(conv,msg,sender,mime,1)`.
- 미디어 키는 본문 키와 동일하게 수신자별 래핑(§7.4).

## 9. 기기 간 키 이전 (key-transfer) + 기타

### 9.1 key-transfer (`v12`)
기존 계정의 X25519 신원키를 구기기 → 신기기로 이전 (히스토리 복호화 유지용). 자체 키 생성 클라이언트는 보통 불필요.

| 경로 | 메서드 | 본문 | 비고 |
|------|--------|------|------|
| `key-transfer/sessions` | POST | `{device:{deviceId,platform,name,appVersion}}` | 구기기: 세션 생성 |
| `key-transfer/sessions/{id}` | GET | — | 세션 상태 폴링 |
| `key-transfer/sessions/claim` | POST | (코드 + 신기기 전송 공개키) | 신기기: 클레임 |
| `key-transfer/sessions/{id}/upload` | POST | `{envelope:{...}}` | 구기기: 봉인된 신원키 업로드 |
| `key-transfer/sessions/{id}/complete` | POST | `{importedKid, deactivateOldDevice}` | 완료 |

**Transfer envelope** (채팅과 달리 **ephemeral** X25519 사용 — 검증된 라운드트립):
```
{ v:1, alg:"X25519-HKDF-SHA256+CHACHA20-POLY1305",
  senderEphemeralPubB64, saltB64, aadB64, ctB64, kid, publicKeyB64 }
```
- info/aad: `"key-transfer:v1|transfer:{sid}|user:{uid}|old:{oldKid}|new:{newKid}|kid:{kid}"`
- 평문 JSON: `{v:1, identityPrivateKeyB64, publicKeyB64, kid, sourceTag}`
- 유도: `wrapKey = HKDF-SHA256(X25519(ephPriv, newDeviceTransferPub), salt, info)` → ChaCha20-Poly1305.

### 9.2 auth/diagnostics
`POST auth/diagnostics` — 임의 진단 페이로드(클라이언트가 구성한 맵) 전송.

### 9.3 엔드포인트가 **아닌** 것 (초기 추출 노이즈 정정)
`set`, `log`, `sync`, `post`, `notification` 은 dex에 문자열로 존재하나 `.c()/.d()` 호출 인자가 아님 → REST 엔드포인트 아님(앱명/로그태그/`NotificationManager` 등). 실제 푸시 토큰 등록은 `user/addNotificationToken`.

## 10. 라이브 검증 결과 (2026-06-02, 실계정)

실제 서버에 대해 다음을 **검증 완료** ✅:
- 전송 계층: base URL + `x-api-key` + `jwt-key`, GET/POST, 에러 파싱
- 인증: `auth/backup-email/login/start` + `/verify` → `user.token`(HS256 JWT) 수신
- **신원키 암호 기반**: 서버 프로필의 `publicKey`(32바이트, **표준 base64**)로 계산한 `kidFromPublicKey`가 서버의 `kid`와 **정확히 일치** → X25519 + sha256[:16] + base64url(kid) + 표준 base64(pubkey) 전부 확인
- `GET user/profile`, `GET chat/conversations`, `GET collections`(3개), `POST collections/collectionFromPin`, `GET chat/{id}/messages`
- WebSocket 핸드셰이크: `wss://...production/` + `jwt-key` 헤더 → OPEN 성공
- **미디어 업로드 전체 루프**: 암호화 → `media/getUploadURL` → S3 PUT(`hai-media-seoul` 버킷) → 다운로드 → 복호화 = 원본 일치 ✅
- **메시지 전송 전체 루프**: 사진 암호화 → 업로드 → 미디어 키 래핑 → `POST chat/{id}/message`(`{success, messageId}`) → 채널에 표시 → 재수신 → 언래핑 → 복호화 = 원본 일치 ✅ (메시지 빌드맵·AAD 문자열·키 래핑 모두 실서버 호환 확인)

송신 파이프라인 확정: outbox(`hf1`) → 미디어 업로드(`i8.b0`=getUploadURL+PUT) → `kq0` → `POST chat/{conversationId}/message` (body=`st1.R` 맵) → 응답 `{messageId}`.

- **소켓 액션**: `deleteMessage`(`{conversationId, messageId}`) → 메시지 삭제 실서버 확인.
- **key-transfer 전체**: 폰(iOS)에서 8자리 코드 → `claim {code, recipientEphemeralPubB64, device}` → 폰 승인 → state `payload_uploaded` → `GET .../payload` → `openTransferEnvelope`로 복호화 → **실제 X25519 신원 개인키 복구**(계정 kid/pubkey 일치). transfer envelope 암호화가 iOS 앱과 바이트 호환 확인.
- **실제 메시지 복호화**: iOS가 보낸 `.mov`(미디어 cipherV=1)를 복구한 개인키로 복호화 → 유효한 QuickTime 복원 ✅
- **폰이 복호화하는 전송**: 복구한 실제 신원키로 사진 암호화·전송 → **공식 iOS 앱에서 정상 표시 확인** ✅

### key-transfer 프로토콜 (확정)
신기기(claim 측) 관점:
1. 폰에서 "다른 기기로 전송" → 8자리 코드 표시 (서버가 세션 생성).
2. 신기기: X25519 임시 키쌍 생성 → `POST key-transfer/sessions/claim {code(8자리), recipientEphemeralPubB64, device:{deviceId,platform,name,appVersion}}` → `{sessionId, state:"claimed", ...}`.
3. 폰에서 승인 → `state:"payload_uploaded"`.
4. `GET key-transfer/sessions/{id}/payload` → `{state, envelope:{v,alg,senderEphemeralPubB64,saltB64,aadB64,ctB64,kid,publicKeyB64}}`.
5. `openTransferEnvelope(envelope, 임시개인키)` → JSON `{identityPrivateKeyB64, publicKeyB64, kid, sourceTag, v}`.
6. `POST key-transfer/sessions/{id}/complete {importedKid, deactivateOldDevice}` → `{state:"consumed"}`.

- **텍스트 E2E 복호화**: iOS 앱이 보낸 실제 텍스트 메시지 다수를 복구한 신원키로 복호화 → 평문 정확 ✅ (텍스트 송/수신 + 미디어 송/수신 모두 양방향 실데이터 검증 완료).
- **메시지 전달 구조 확정**: 소켓 연결 상태에서 폰이 메시지를 보내도 소켓 프레임 0개 → 전달은 FCM+REST, 소켓은 presence 전용 (7.1).
- **폴링 수신**: `chat.watchMessages`로 `getMessages` 폴링 동작 확인 (중복 제거).

남은 미검증 (구현 불가/불필요): WebSocket presence 푸시 프레임 스키마(타 참가자 온라인 필요), WebAuthn verify 페이로드(FIDO2 인증기 필요).
