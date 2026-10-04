# RakshaSetu Cross-Team Integration Guide

This guide establishes the contractual interfaces and operational invariants between the WebSocket Gateway (`ws-gateway`) and the Mobile, Cryptographic, and Backend REST API components.

---

## 1. Flutter Mobile Client Integration (Smit)

### Connection Handshake & Authentication
1. **Endpoint**: `ws://<host>:3001` (or TLS `wss://<host>:3001`).
2. **Initial Frame**: Mobile clients **MUST** send the `auth` frame within 10 seconds of establishing the WebSocket transport before sending any operational messages:
   ```json
   {
     "v": 1,
     "event": "auth",
     "id": "auth-init-001",
     "payload": {
       "token": "<GENUINE_ACCESS_TOKEN_FROM_LOGIN>"
     }
   }
   ```
3. **Authentication Response**:
   - Success:
     ```json
     {
       "v": 1,
       "event": "auth:ok",
       "id": "auth-init-001",
       "payload": {
         "userId": "usr-123456"
       }
     }
     ```
   - Failure: The gateway responds with an error frame and immediately terminates the WebSocket connection with close code `4001` or `4003`.

### Message Sending & Counter Invariant
- **Strict FIFO Resend**: The mobile client **MUST resend unacknowledged messages in ascending counter order before transmitting newer sends**.
  - The server enforces a strictly monotonic counter per sender in PostgreSQL (`WHERE last_counter < EXCLUDED.last_counter`).
  - If the client transmits message $N+1$ and subsequently attempts to send message $N$, the server rejects message $N$ with error code `COUNTER_REPLAY`.
- **At-Least-Once Delivery & Deduplication**:
  - The server guarantees at-least-once delivery via real-time pub/sub (`NOTIFY gw_msg`) and undelivered backlog sweep (`delivered_at IS NULL`).
  - The client **MUST deduplicate incoming messages by `id` (UUID)**. If an acknowledgment was lost in flight during transport interruption, duplicate redelivery will occur.
- **Display Ordering**:
  - Clients **MUST sort messages locally for display; `seq` is NOT guaranteed to be commit-ordered or gap-free**.
  - PostgreSQL sequences allocate `seq` numbers at insert time, which can complete out-of-order under concurrent transactions or leave gaps on rollback.
- **Envelope & Binary Fields**:
  - Transmit all frames as JSON: `{"v":1,"event":"...","id":"...","payload":{...}}`.
  - Cryptographic fields (`ciphertext`, `ratchetHeader`) **MUST** be standard base64 strings (`RFC 4648`).
  - **Payload Ceiling**: The maximum payload frame size is 64 KB (`MAX_PAYLOAD_BYTES: 65536`), supporting ~45 KB binary ciphertext (61,440 base64 chars) and 2 KB ratchet header. Media and file attachments are out of scope for this version.

### Delivery Receipts
Immediately upon writing received ciphertext to local secure storage, the client must acknowledge delivery:
```json
{
  "v": 1,
  "event": "message:delivered",
  "id": "ack-001",
  "payload": {
    "id": "<MESSAGE_UUID>",
    "senderId": "<SENDER_USER_ID>"
  }
}
```
- **Sender Disambiguation (`payload.senderId`)**:
  - Clients **should send `senderId`** alongside `id` to disambiguate delivery receipts when two senders happen to generate identical client message UUIDs.
  - `senderId` is **optional on the server** for backward compatibility with existing clients.
  - **Validation Behavior**: If `senderId` is supplied, the database update checks `m.sender_id = $3`. If it does not match the stored message sender, the update affects zero rows and the server rejects the receipt with error code `VALIDATION_FAILED` (`"Invalid message identifier"`).
  - **Omission Fallback**: If `senderId` is omitted, the server retains the existing authenticated-recipient authorization check, matching solely on the authenticated recipient's identity (`recipient_id`) and message identifier.

### Core 5-Frame Protocol Sequence (App-Team Ready Examples)

Below is the coherent end-to-end lifecycle for sending and acknowledging an encrypted message between Sender (`usr-sender-101`) and Recipient (`usr-recipient-202`):

#### 1. Authentication Handshake (`auth`, Client -> Server)
*Sent immediately upon connection opening; authenticates connection via JWT from `/login`.*
```json
{
  "v": 1,
  "event": "auth",
  "id": "auth-init-001",
  "payload": {
    "token": "<JWT_ACCESS_TOKEN>"
  }
}
```
*(Server acknowledges with `auth:ok`: `{"v":1,"event":"auth:ok","id":"auth-init-001","payload":{"userId":"usr-sender-101"}}`).*

#### 2. Message Send (`message:send`, Client -> Server)
*Dispatched by sender client to transmit 1:1 or group ciphertext. Exactly one of `recipientId` or `groupId` must be non-null.*
```json
{
  "v": 1,
  "event": "message:send",
  "id": "msg-send-001",
  "payload": {
    "id": "c1f7a24a-2f41-4d7a-8d76-bc3e7a17cf12",
    "recipientId": "usr-recipient-202",
    "msgType": 0,
    "counter": 1,
    "ciphertext": "ZXhhbXBsZS1jaXBoZXJ0ZXh0LWJhc2U2NA==",
    "ratchetHeader": "ZXhhbXBsZS1yYXRjaGV0LWhlYWRlcg=="
  }
}
```

#### 3. Message Acknowledgment (`message:ack`, Server -> Client)
*Returned to sender client once PostgreSQL transaction commits.*
```json
{
  "v": 1,
  "event": "message:ack",
  "id": "msg-send-001",
  "payload": {
    "id": "c1f7a24a-2f41-4d7a-8d76-bc3e7a17cf12",
    "status": "stored",
    "seq": 4501,
    "sentAt": "2026-10-04T08:00:00.123Z"
  }
}
```

#### 4. Message Push / Receive (`message:receive`, Server -> Recipient Client)
*Pushed to recipient client over active WebSocket or delivered during offline catch-up.*
```json
{
  "v": 1,
  "event": "message:receive",
  "payload": {
    "id": "c1f7a24a-2f41-4d7a-8d76-bc3e7a17cf12",
    "senderId": "usr-sender-101",
    "groupId": null,
    "msgType": 0,
    "counter": 1,
    "ciphertext": "ZXhhbXBsZS1jaXBoZXJ0ZXh0LWJhc2U2NA==",
    "ratchetHeader": "ZXhhbXBsZS1yYXRjaGV0LWhlYWRlcg==",
    "sentAt": "2026-10-04T08:00:00.123Z",
    "seq": 4501
  }
}
```

#### 5. Delivery Receipt (`message:delivered`, Recipient Client -> Server)
*Sent by recipient client immediately after writing received ciphertext to local secure storage.*
```json
{
  "v": 1,
  "event": "message:delivered",
  "id": "ack-deliv-001",
  "payload": {
    "id": "c1f7a24a-2f41-4d7a-8d76-bc3e7a17cf12",
    "senderId": "usr-sender-101"
  }
}
```

### Close Codes & Client Reconnection Policy
| Code | Reason | Meaning | Client Action |
| :--- | :--- | :--- | :--- |
| `1001` | Going Away | Server is gracefully restarting or shutting down | **Reconnect** with exponential backoff and jitter. |
| `4001` | `SESSION_SUPERSEDED` | Another device/connection authenticated for this user | **DO NOT reconnect**. Display "Signed in elsewhere". |
| `4002` | `SLOW_CONSUMER` | Client send buffer overflowed (backpressure triggered) | **Reconnect** after a short delay once local buffers drain. |
| `4003` | `TOKEN_EXPIRED` | JWT access token expired | **Refresh token** via REST `/refresh-token` then **reconnect** with new token. |
| `4004` | `ACCOUNT_DISABLED` | User status changed from `APPROVED` (e.g. suspended) | **DO NOT reconnect**. Display account suspension message. |
| `4005` | `RATE_LIMITED` | Token-bucket rate limit exceeded | **Reconnect** with substantial backoff. Resend dropped messages in order. |
| `1006` | Abnormal Closure | TCP transport dropped or heartbeat ping/pong missed | **Reconnect** with exponential backoff and jitter. |

---

## 2. Cryptographic Layer Integration (Shravan)

### Replay Defense & Device Scoping
- **Single Active Device Per User**: The gateway architecture strictly enforces **one active connection per user**.
  - Authenticating on a new connection automatically supersedes and terminates any older connection of that user with error frame `SESSION_SUPERSEDED` and close code `4001`.
  - Clients **MUST NOT** auto-reconnect on code `4001`.
  - **Evolution Note**: The monotonic counter in `sender_counters` is currently scoped per sender (`sender_id`). If multi-device support is implemented in future releases, scoping will be expanded to composite key `(sender_id, device_id)`. The column `device_id` is already provisioned in the `messages` table schema.
- **Prekey Tables & Pass-Through**:
  - Tables `signed_prekeys` and `one_time_prekeys` are indexed on `(user_id, key_id)` with cascading foreign keys on `user_id`.
  - The gateway treats all cryptographic bytes as opaque buffers; no cryptographic key parsing or ratchet state inspection is performed server-side.
  - Zero plaintext is ever handled, processed, or logged by the gateway.

---

## 3. Backend REST API & Database Integration (Shantanu)

### Target Scope & Verification Boundaries
- **Local Integration Against Checked-Out Source (VERIFIED)**:
  - Verified against the local backend service built and executed from the repository source (`backend/`).
  - Proves contract conformance with live `POST /request-otp` and `POST /login` endpoints, returning genuine HMAC-SHA256 tokens and session state.
- **Deployed Shantanu Service (UNVERIFIED IN LOCAL ENVIRONMENT)**:
  - Deployed staging or production REST services hosted externally by Shantanu were **not** probed and remain **unverified** in this local, offline environment.
  - Contract verification against deployed infrastructure will take place once dedicated staging infrastructure is accessible.

### Real Authentication Alignment (`/login` & `/request-otp`)
- **Token Verification**:
  - Algorithm: `HS256`
  - Issuer: `"raksha-setu"`
  - Audience: `"raksha-setu-api"`
  - Secret Handling: `JWT_SECRET` is passed **directly as a UTF-8 string** to `jwt.verify` (matching `backend/src/middleware/auth.ts`).
  - Required Claims: `userId` (string) and `role` (`"ADMIN" | "USER"`).
- **Token Acquisition**:
  - User registers via `POST /register`.
  - Admin approves via `POST /admin/approve/:id`.
  - User requests OTP via `POST /request-otp` (`{ phone }`).
  - User logs in via `POST /login` (`{ phone, otp }`), returning `{ accessToken, user }`.
  - The issued `accessToken` is passed to `ws-gateway`'s `auth` frame.

### Database Schema Alignment
The gateway operates against the merged PostgreSQL schema including migrations:
1. `20260929181140_init`: Initial schema (users, groups, group_members, messages, audit_log).
2. `20260930100000_add_verification_otp`: OTP hash and expiry on verification requests.
3. `20260930110000_add_refresh_tokens`: Refresh token table.
4. `20260930120000_make_group_key_nullable`: Nullable group keys.
5. `20261003000000_gateway_additive`: Delivery tracking, sender counters, prekeys, partial indexes (`messages_undelivered_idx`, `message_deliveries_undelivered_idx`).

### Least-Privilege Gateway Role (`raksha_gateway`)
The runtime gateway uses the `raksha_gateway` role defined in `db/roles.sql`:
- **ZERO DELETE**: Denied across all tables.
- **Column-Level UPDATE**: Permitted strictly on `messages(delivered_at)`, `message_deliveries(delivered_at)`, and `sender_counters(last_counter)`.
- **Operational INSERT**: Permitted on `messages`, `message_deliveries`, `sender_counters`.
- **Read-Only SELECT**: Permitted on `users`, `groups`, `group_members`, `signed_prekeys`, `one_time_prekeys`.
- **Denied Tables**: No access granted to `verification_requests`, `refresh_tokens`, `audit_log`.
- **Denied DDL**: `CREATE`, `ALTER`, `DROP`, `TRUNCATE` strictly denied.

---

## 4. Docker Compose Integration Snippet

*(Documentation only; for Shantanu's review prior to updating root `docker-compose.yml`)*

```yaml
  ws-gateway:
    build:
      context: ./ws-gateway
    env_file:
      - ./backend/.env
    environment:
      NODE_ENV: development
      PORT: "3001"
      DATABASE_URL: postgresql://raksha_gateway@db:5432/raksha_setu?schema=public
      ALLOWED_ORIGINS: http://localhost:5173
      LOG_LEVEL: info
    ports:
      - "127.0.0.1:3001:3001"
    depends_on:
      db:
        condition: service_healthy
```
