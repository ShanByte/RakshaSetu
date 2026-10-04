# 🛡️ RakshaSetu: Cross-Team Cryptographic & Technical API Contract

> [!IMPORTANT]
> **LIVE MESSAGING CONTRACT NOTICE:** The live, authoritative contract for WebSocket messaging, envelope formats, frame schemas, delivery guarantees, and sequence tracking is defined in [docs/ws-gateway/ws-contract.md](ws-gateway/ws-contract.md). This document serves as the cross-team architectural reference.

**Document Version:** `1.1.0`  
**Status:** `DRAFT — PENDING LIBSIGNAL PROTOTYPE & TEAM APPROVAL`  

### Team Ownership & Boundary Matrix
- **Shravan:** Flutter $\leftrightarrow$ native Android/iOS Signal integration and security/cryptography layer implementation. (Does NOT implement REST routes, WebSocket relays, Prisma schema/migrations, or dashboard UI).
- **Pruthviraj:** Backend REST API, WebSocket connection/queueing/relay infrastructure, database schema, and Prisma migrations.
- **Shantanu:** Admin dashboard UI, verification workflows, and security visualization.

> **CRITICAL ARCHITECTURAL NOTICE:**  
> All REST endpoints, WebSocket message frames, and database models defined in this document represent **cross-team integration contracts and Requests for Comments (RFCs)**. They are **NOT** implemented by Shravan in this documentation task.

---

## 1. Architectural Scope & Operating Principles

This technical contract defines the authoritative data formats, cryptographic boundaries, API schemas, and event payloads binding the RakshaSetu system components together.

### Core System Invariants
1. **Zero-Knowledge Server Principle:** The backend server and persistent database must **never** receive, store, or process private keys, plaintext message bodies, group sender keys, or plaintext media keys.
2. **Standard Cryptographic Implementations Only:** Homemade cryptographic primitives are strictly prohibited. Signal Protocol operations use official `libsignal` binaries wrapped via native platform channels (Android/iOS). Client-side media encryption uses standard authenticated AES-256-GCM.
3. **Defense-in-Depth Separation:** Network-layer security (WireGuard), media-layer encryption (AES-GCM), and message-layer security (Signal Protocol) operate independently. Failure or inspection at any one layer does not compromise the others.
4. **Encoding Standard:** All raw binary cryptographic material (keys, nonces, signatures, ciphertexts, hashes) transported via JSON REST APIs or WebSocket frames must be encoded as standard **Base64** strings unless an explicit binary wire layout is specified.

---

## 2. Signal Protocol & Cryptographic Interfaces

### 2.1 Identity Keys
* **Cryptographic Algorithm:** Curve25519 (X25519 for key agreement / Ed25519 for signatures via `libsignal`).
* **Key Length:** Exactly 32 bytes (raw public key).
* **Wire Representation:** Base64-encoded string (44 characters, ending with `=` or `==`).
* **Storage in DB:** `User.publicIdentityKey` (PostgreSQL `BYTEA`).

### 2.2 X3DH PreKey Bundle Specifications (Contract for Pruthviraj & Shravan)
To initiate a 1:1 end-to-end encrypted session using the Extended Triple Diffie-Hellman (X3DH) protocol, the client publishes and retrieves public PreKey bundles.

#### 2.2.1 PreKey Bundle Publishing (`POST /api/v1/prekeys`)
* **Owner / Implementer:** Pruthviraj (REST Endpoint) & Shravan (Client Integration).
* **Caller:** Mobile Client (upon initial account approval or periodic key replenishment).
* **Authentication:** Requires `Authorization: Bearer <accessToken>`.

**Request Payload (`application/json`):**
```json
{
  "registrationId": 184729,
  "identityKey": "tD+v7vR3Z4R4e9yJ1mK8L0vB7xN9qW2eE4rT6yU8iO0=",
  "signedPreKey": {
    "keyId": 1,
    "publicKey": "uN+w8wS4a5S5f0zK2nL9M1wC8yO0rX3fF5sU7zV9jP1=",
    "signature": "kE+x9xT5b6T6g1aL3oM0N2xD9zP1sY4gG6tV8aW0kQ2lR3mS5tU7vW9xY1zA3bC5dE7fG9hI1jK3lM5nO7pQ9rS1tU3vW5xY7zA9bC1dE3fG5hI7jK9lM1nO3pQ=="
  },
  "oneTimePreKeys": [
    {
      "keyId": 101,
      "publicKey": "aB+c1dE2fG3hI4jK5lM6nO7pQ8rS9tU0vW1xY2zA3bC="
    },
    {
      "keyId": 102,
      "publicKey": "dE+f4gH5iJ6kL7mN8oP9qR0sT1uV2wX3yZ4aB5cD6eF="
    }
  ]
}
```

**Response Payload (`201 Created`):**
```json
{
  "status": "success",
  "publishedKeysCount": 100,
  "expiresAt": "2026-10-16T00:00:00.000Z"
}
```

#### 2.2.2 PreKey Bundle Fetching (`GET /api/v1/prekeys/:userId`)
* **Owner / Implementer:** Pruthviraj (REST Endpoint).
* **Caller:** Mobile Client (prior to sending the initial message to a peer).
* **Behavior:** Returns Bob's identity key, signed prekey, and **atomically pops exactly one** unused One-Time PreKey (OTPK). If the OTPK pool is exhausted, `oneTimePreKey` will be `null` (degrades to 3-DH X3DH as per Signal specification).

**Response Payload (`200 OK`):**
```json
{
  "userId": "cuid_recipient_bob_789",
  "registrationId": 184729,
  "identityKey": "tD+v7vR3Z4R4e9yJ1mK8L0vB7xN9qW2eE4rT6yU8iO0=",
  "signedPreKey": {
    "keyId": 1,
    "publicKey": "uN+w8wS4a5S5f0zK2nL9M1wC8yO0rX3fF5sU7zV9jP1=",
    "signature": "kE+x9xT5b6T6g1aL3oM0N2xD9zP1sY4gG6tV8aW0kQ2lR3mS5tU7vW9xY1zA3bC5dE7fG9hI1jK3lM5nO7pQ9rS1tU3vW5xY7zA9bC1dE3fG5hI7jK9lM1nO3pQ=="
  },
  "oneTimePreKey": {
    "keyId": 101,
    "publicKey": "aB+c1dE2fG3hI4jK5lM6nO7pQ8rS9tU0vW1xY2zA3bC="
  }
}
```

#### 2.2.3 One-Time PreKey Replenishment (`POST /api/v1/prekeys/replenish`)
* **Trigger:** Mobile client detects remaining OTPK pool on server $< 20$.
* **Payload:** Submits an array of 80 new `{ keyId: number, publicKey: string }` entries.

---

### 2.3 1:1 Encrypted Message Envelope
Matches the existing database `Message` model ([schema.prisma](file:///c:/Users/Shravan/OneDrive/Desktop/RakshaSetu/backend/prisma/schema.prisma)):

| Database Column | Data Type | Transport Encoding | Description |
| :--- | :--- | :--- | :--- |
| `senderId` | `String` (cuid) | String | User ID of sender |
| `recipientId` | `String?` (cuid) | String | User ID of recipient (for 1:1) |
| `ciphertext` | `Bytes` | Base64 String | **Serialized libsignal ciphertext/protocol bytes.** (Not application AES-GCM; media uses separate AES-GCM). |
| `ratchetHeader` | `Bytes` | Base64 String | **Protocol/header bytes generated by the selected client-side crypto implementation. The backend treats these bytes as opaque data.** |

**WebSocket Transmission Frame (Client $\leftrightarrow$ Server Relay):**
```json
{
  "action": "send_message",
  "data": {
    "recipientId": "cuid_recipient_bob_789",
    "ratchetHeader": "3m0V...base64_opaque_protocol_header...==",
    "ciphertext": "k9Z1...base64_serialized_libsignal_ciphertext...==",
    "clientMessageId": "uuidv4-client-generated-tracking-id"
  }
}
```

---

### 2.4 Group Messaging & Sender-Key Requirements

Group messaging utilizes the **Signal Sender Key Protocol** provided by the official `libsignal` implementation.

#### 2.4.1 Sender Key Distribution Message (SKDM) Transport
Sender Key Distribution Message (SKDM) is generated, serialized, parsed, and processed by the selected `libsignal` implementation. The application transports the serialized `libsignal` SKDM as opaque bytes and does not define its own cryptographic wire format.

* **Transport Mechanism:** Before a member sends to a group or after an eviction re-key event, the client generates an SKDM via `libsignal` and distributes it **pairwise** to each active group member via their established 1:1 Signal channel.
* **No Homemade Fields:** The application never exposes, defines, or parses internal cryptographic fields (such as chain keys, signing keys, or iteration counters) at the application layer.

**SKDM Application Transport Frame:**
```json
{
  "type": "sender_key_distribution",
  "groupId": "cuid_group_tactical_alpha_123",
  "skdmOpaqueBytes": "base64_serialized_libsignal_skdm_bytes=="
}
```

#### 2.4.2 Group Ciphertext Transmission
Once SKDMs are distributed, group messages require only **one ciphertext upload** to the backend relay:

```json
{
  "action": "send_group_message",
  "data": {
    "groupId": "cuid_group_tactical_alpha_123",
    "ciphertext": "base64_opaque_group_ciphertext_bytes==",
    "clientMessageId": "uuidv4-client-generated-tracking-id"
  }
}
```
* **Server Action:** Server checks that `senderId` is an active member in `GroupMember` for `groupId`. If verified, server fans out the exact opaque payload to all current members over WebSocket. Server does not decrypt.

#### 2.4.3 Group Membership Re-Keying Protocol
1. **Member Added (Backward Secrecy):**
   - Senders advance their session or distribute a fresh Sender Key for the new member. Prior group history remains undecryptable to the new member.
2. **Member Removed / Evicted (Forward Secrecy):**
   - Backend broadcasts control message:
     ```json
     {
       "event": "GROUP_MEMBERSHIP_CHANGED",
       "groupId": "cuid_group_tactical_alpha_123",
       "action": "MEMBER_REMOVED",
       "removedUserId": "cuid_user_dave_456",
       "epoch": 2
     }
     ```
   - **Mandatory Mobile Client Reaction:** Remaining members immediately **invalidate and purge** their existing Sender Key session for `groupId`. The next outgoing message forces generation of a new Sender Key distributed **only to the updated roster**. Dave never receives the new SKDM.

---

### 2.5 Safety-Number / Identity Verification Interface
* **Standard:** The exact identity-verification, safety-number display, and QR representation must be provided by the selected `libsignal` API/version and finalized after the Android/iOS prototype. Do not implement a custom fingerprint or QR format.
* **Thread-Locking Policy:** If a user's Identity Key changes (detected on incoming prekey or message), the client UI must **lock message transmission** and show:
  > `⚠️ SECURITY ALERT: Safety number with [Officer Name] has changed. Tap to verify new identity.`

---

## 3. WebRTC Signaling & Security Architecture

### 3.1 Signaling Transport Rule
* **Strict Boundary:** WebRTC signaling **must strictly use the existing/planned authenticated WebSocket relay** (owned by Pruthviraj). No secondary or unauthenticated signaling servers are permitted. Shravan will not construct or alter the WebSocket infrastructure.
* **Identity-Authenticated Signaling:** To prevent signaling Man-in-the-Middle (MitM) attacks or tampering with call parameters, the signaling payload (`offer`, `answer`, `ice_candidate`) is **serialized as a JSON string and encrypted via the 1:1 Signal Protocol session** before being dispatched over WebSocket.

### 3.2 Signaling WebSocket Message Schemas

#### 3.2.1 Call Offer Frame
```json
{
  "action": "webrtc_signal",
  "callId": "cuid_call_session_999",
  "recipientId": "cuid_recipient_bob_789",
  "type": "OFFER",
  "encryptedSignal": {
    "ratchetHeader": "base64_opaque_header==",
    "ciphertext": "base64_signal_ciphertext_containing_sdp_offer=="
  }
}
```

#### 3.2.2 Decrypted Inner SDP Offer Payload
```json
{
  "callId": "cuid_call_session_999",
  "sdp": "v=0\r\no=- 48201 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=fingerprint:sha-256 4A:AD:B9:...\r\n...",
  "callType": "AUDIO_TACTICAL",
  "dtlsFingerprint": "4A:AD:B9:12:34:56:78:90:AB:CD:EF:12:34:56:78:90:AB:CD:EF:12:34:56:78:90:AB:CD:EF:12:34:56:78:90"
}
```

#### 3.2.3 ICE Candidate Frame
```json
{
  "action": "webrtc_signal",
  "callId": "cuid_call_session_999",
  "recipientId": "cuid_recipient_bob_789",
  "type": "ICE_CANDIDATE",
  "encryptedSignal": {
    "ratchetHeader": "base64_opaque_header==",
    "ciphertext": "base64_signal_ciphertext_containing_ice_candidate=="
  }
}
```

### 3.3 DTLS-SRTP Security Verification
1. **WebRTC Transport Security:** DTLS-SRTP is the mandatory media transport security mechanism automatically negotiated by WebRTC (RFC 8827). Plaintext RTP is rejected at the engine level.
2. **Signaling Identity Authentication:** Signal-authenticated signaling provides the identity-authentication mechanism that binds the caller and callee identities to the SDP session exchange.
3. **Application Verification Note:** **Explicit application-level certificate/fingerprint verification must be validated against the actual Flutter/native WebRTC APIs before being made mandatory.** Standard WebRTC stacks automatically cross-check the certificate against the `a=fingerprint` attribute in the remote SDP.

---

## 4. Ephemeral TURN Credential Contract (CoTURN REST API)

### 4.1 REST Request (`GET /api/v1/webrtc/turn-credentials`)
* **Contract for Pruthviraj:** Backend endpoint generating ephemeral CoTURN credentials.
* **Authentication:** Requires `Authorization: Bearer <accessToken>`.

### 4.2 REST Response (`200 OK`)
Matches standard RFC 5766 / draft-uberti-behave-turn-rest-00:

```json
{
  "iceServers": [
    {
      "urls": [
        "stun:turn.rakshasetu.mil.in:5349",
        "turns:turn.rakshasetu.mil.in:5349?transport=tcp"
      ]
    },
    {
      "urls": [
        "turn:turn.rakshasetu.mil.in:5349?transport=udp",
        "turn:turn.rakshasetu.mil.in:5349?transport=tcp"
      ],
      "username": "1760000000:cuid_user_alice_123",
      "credential": "base64_hmac_sha1_credential=="
    }
  ],
  "ttlSeconds": 86400,
  "expiresAt": "2026-10-03T00:40:00.000Z"
}
```

### 4.3 Generation Parameters
* **Shared Secret:** `env.TURN_SHARED_SECRET` (configured identically on CoTURN and Backend).
* **Expiry:** Current UNIX epoch timestamp + 86,400 seconds (24 hours).
* **Format:** `username = "${expiryTimestamp}:${userId}"`.
* **Credential:** `Base64(HMAC-SHA1(TURN_SHARED_SECRET, username))`.

---

## 5. Client-Side Secure Media Encryption

Media encryption is **100% client-owned**. The backend storage layer (Pruthviraj) handles only **opaque encrypted binary blobs**.

```
┌────────────────────────────────────────────────────────────────────────┐
│                   ENCRYPTED MEDIA BINARY BLOB FORMAT                   │
├─────────────────┬──────────────┬──────────────┬────────────────────────┤
│ Magic Header    │ IV / Nonce   │ Auth Tag     │ Ciphertext             │
│ (8 Bytes)       │ (12 Bytes)   │ (16 Bytes)   │ (Variable Length)      │
│ ASCII: RAKSHAM1 │ CSPRNG Nonce │ AES-GCM Tag  │ AES-256-GCM Payload    │
└─────────────────┴──────────────┴──────────────┴────────────────────────┘
```

### 5.1 Binary Envelope Specification
* **Total Overhead:** Exactly 36 bytes prepended to the ciphertext.
* **Magic Header (`0x00 - 0x07`):** `RAKSHAM1` (Hex: `52 41 4B 53 48 41 4D 31`). Identifies format version.
* **IV / Nonce (`0x08 - 0x13`):** 12 bytes generated via CSPRNG. **Rule:** A fresh 32-byte key is generated per attachment; nonce is never reused with the same key.
* **Auth Tag (`0x14 - 0x23`):** 16-byte (128-bit) GCM authentication tag.
* **Ciphertext (`0x24 - EOF`):** Encrypted media bytes.
* **File Size Constraint:** For MVP, single-pass memory safety mandates file sizes $\le 25\text{ MB}$.

### 5.2 Storage API Contract (`POST /api/v1/media/upload`)
* **Contract for Pruthviraj:** Storage endpoint receiving opaque binary streams.
* **Content-Type:** `application/octet-stream` or `multipart/form-data`.
* **Payload:** Opaque binary blob matching Section 5.1 layout.

**Response (`201 Created`):**
```json
{
  "mediaId": "cuid_media_blob_555",
  "storageUrl": "/api/v1/media/cuid_media_blob_555",
  "fileSizeBytes": 4194340,
  "uploadedAt": "2026-10-02T00:40:00.000Z"
}
```

### 5.3 Signal Key Delivery Descriptor
The sender wraps media decryption parameters into an inner JSON payload sent via 1:1 Signal Double Ratchet or Group Sender Key:

```json
{
  "type": "media_attachment",
  "mediaId": "cuid_media_blob_555",
  "downloadUrl": "/api/v1/media/cuid_media_blob_555",
  "mediaKey": "base64_32_byte_symmetric_key==",
  "fileHashSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "mimeType": "image/jpeg",
  "fileName": "tactical_briefing.jpg",
  "fileSizeBytes": 4194304
}
```

### 5.4 Client Verification & Tamper Resistance
1. Recipient downloads binary blob from `downloadUrl`.
2. Computes `SHA256(downloadedBlob)`. Compares against `fileHashSha256`. If mismatched $\to$ abort download (tamper detection).
3. Validates Magic Header equals `RAKSHAM1`.
4. Extracts 12-byte IV and 16-byte Auth Tag.
5. Decrypts ciphertext using `mediaKey` with AES-256-GCM.
6. Renders media strictly in memory with Android `FLAG_SECURE` enabled.

---

## 6. VPN & Security State Management

### 6.1 State Machine & Events (Mobile Client Layer)

```
        ┌──────────────────────────────────────────────────┐
        │                 VPN_DISCONNECTED                 │
        └────────────────────────┬─────────────────────────┘
                                 │
                    [ User logs in / App starts ]
                                 ▼
        ┌──────────────────────────────────────────────────┐
        │                 VPN_CONNECTING                   │
        └────────────────────────┬─────────────────────────┘
                                 │
                   [ Handshake Successful ]
                                 ▼
        ┌──────────────────────────────────────────────────┐
        │                  VPN_CONNECTED                   │
        │  • Normal secure operations                      │
        │  • Sockets routed via tun0                       │
        └────────────────────────┬─────────────────────────┘
                                 │
                 [ Connection drops / Keepalive fails ]
                                 ▼
        ┌──────────────────────────────────────────────────┐
        │            VPN_CIRCUIT_BREAKER_ACTIVE            │
        │  • App-level circuit breaker engages             │
        │  • Outgoing HTTP/WSS requests aborted in memory  │
        │  • UI shows: "SECURE NETWORK FROZEN: REPAIRING"  │
        └──────────────────────────────────────────────────┘
```

### 6.2 OS Platform Integration Realities

| Platform | Enforcement Mechanism | Documented Platform Exclusions |
| :--- | :--- | :--- |
| **Android** | `VpnService` + System "Always-on VPN" + "Block connections without VPN" (`Settings.Secure.ALWAYS_ON_VPN_LOCKDOWN`). | Android OS kernel `netd` drops all non-VPN sockets. Sockets created by app must call `VpnService.protect()` to establish tunnel. |
| **iOS** | `NEPacketTunnelProvider` with `includeAllNetworks = true` and `NEOnDemandRuleConnect`. | **Apple Platform Exclusions:** APNs push notifications, captive portal probes, VoLTE/IMS carrier traffic, and local LAN services bypass VPN by Apple OS design. |

### 6.3 Application Circuit Breaker
If the underlying OS fails to block traffic or is transitioning, the RakshaSetu mobile application maintains an internal network interceptor:
```dart
if (vpnState != VpnState.CONNECTED) {
  throw NetworkSecurityViolationException("VPN tunnel is not active. Transmission blocked.");
}
```

---

## 7. Security Telemetry & Anomaly Events

* **Contract for Shantanu & Pruthviraj:** Admin Dashboard feed and audit logger.
* **Delivery:** WebSocket administrative topic (`admin:security_alerts`) and persisted to `AuditLog`.

### 7.1 Anomaly Event Types

| Event Name | Severity | Trigger Criteria | Automated System Action |
| :--- | :---: | :--- | :--- |
| `ANOMALY_IMPOSSIBLE_TRAVEL` | `CRITICAL` | User authenticates from 2 IPs where distance / time $> 800\text{ km/h}$. | Revokes all refresh tokens; sets user status to `PENDING`. |
| `ANOMALY_BRUTE_FORCE_OTP` | `HIGH` | $> 5$ invalid OTP attempts within 5 minutes on one account. | Locks OTP verification for 15 minutes; alerts admin. |
| `ANOMALY_REVOKED_TOKEN_REUSE` | `CRITICAL` | Request presents a refresh token that was already marked `revokedAt`. | Invariant breach: immediately revokes **all** active tokens for user. |
| `ANOMALY_PREKEY_DEPLETION` | `MEDIUM` | Single IP or user pulls $> 50$ OTPKs per minute without messaging. | Throttles prekey vending endpoint for that requester. |

### 7.2 Standard Anomaly Payload Schema
```json
{
  "eventId": "evt_cuid_1029384756",
  "eventName": "ANOMALY_IMPOSSIBLE_TRAVEL",
  "severity": "CRITICAL",
  "timestamp": "2026-10-02T00:40:00.000Z",
  "actorId": "cuid_user_violator_123",
  "metadata": {
    "previousLocation": {
      "ip": "103.21.12.1",
      "city": "New Delhi",
      "country": "IN",
      "timestamp": "2026-10-02T00:10:00.000Z"
    },
    "currentLocation": {
      "ip": "185.220.101.5",
      "city": "Frankfurt",
      "country": "DE",
      "timestamp": "2026-10-02T00:25:00.000Z"
    },
    "calculatedVelocityKmh": 2480.5,
    "thresholdKmh": 800.0
  },
  "actionTaken": "SESSIONS_REVOKED_AND_USER_LOCKED"
}
```

---

## 8. Database Requirements for Pruthviraj (Schema RFC)

> **IMPORTANT:** In strict compliance with project constraints, **no migrations or schema changes have been made**.  
> The following models represent the **Request for Comments (RFC)** that Pruthviraj will implement when database updates resume.

### 8.1 Required New Models

```prisma
// RFC: For Pruthviraj to add in future migration

model PreKeyBundle {
  id                  String           @id @default(cuid())
  userId              String           @unique @map("user_id")
  registrationId      Int              @map("registration_id")
  identityKey         Bytes            @map("identity_key")
  signedPreKeyId      Int              @map("signed_pre_key_id")
  signedPreKey        Bytes            @map("signed_pre_key")
  signedPreKeySig     Bytes            @map("signed_pre_key_signature")
  createdAt           DateTime         @default(now()) @map("created_at")
  updatedAt           DateTime         @updatedAt @map("updated_at")

  user                User             @relation(fields: [userId], references: [id], onDelete: Cascade)
  oneTimePreKeys      OneTimePreKey[]

  @@map("prekey_bundles")
}

model OneTimePreKey {
  id             String       @id @default(cuid())
  bundleId       String       @map("bundle_id")
  keyId          Int          @map("key_id")
  publicKey      Bytes        @map("public_key")
  consumedAt     DateTime?    @map("consumed_at")

  bundle         PreKeyBundle @relation(fields: [bundleId], references: [id], onDelete: Cascade)

  @@unique([bundleId, keyId])
  @@map("one_time_prekeys")
}

model MediaAttachment {
  id             String       @id @default(cuid())
  uploaderId     String       @map("uploader_id")
  fileHashSha256 String       @map("file_hash_sha256")
  fileSizeBytes  Int          @map("file_size_bytes")
  storagePath    String       @map("storage_path")
  createdAt      DateTime     @default(now()) @map("created_at")

  uploader       User         @relation(fields: [uploaderId], references: [id], onDelete: Restrict)

  @@map("media_attachments")
}
```

### 8.2 Compatibility with Existing Schema Fields
- `User.publicIdentityKey` (BYTEA): Retained as the root public identity key for fast validation.
- `Message.ciphertext` & `Message.ratchetHeader`: Retained exactly as-is. Transports base64-decoded bytes directly to database storage.
- `Group.groupKeyWrappedDefault` & `GroupMember.wrappedGroupKey`: These fields were designed for a symmetric wrapping model. For Signal Sender Keys, group session state is stored entirely on client devices; these columns can store initial bootstrap tokens or remain untouched without impacting Sender Key operations.

---

## 9. Verification & Compliance Sign-Off

This document serves as the integration draft across teams. Revisions and updates will occur following the mobile `libsignal` platform prototype and formal team approval.
