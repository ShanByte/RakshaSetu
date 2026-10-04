# WebSocket Gateway Interface Contract

> **STATUS: PENDING TEAM ACK**  
> *Shared contract between WebSocket Gateway (Pruthviraj), Flutter Client (Smit), Crypto Layer (Shravan), and Backend API (Shantanu).*

---

## 1. Frame Envelope

All client-server WebSocket messages are transmitted as text frames containing serialized JSON:

```json
{
  "v": 1,
  "event": "event:name",
  "id": "optional-client-correlation-id",
  "payload": {}
}
```

### Binary Encoding Rules
- All cryptographic binary fields (`ciphertext`, `ratchetHeader`, public keys) **MUST** be encoded as standard base64 strings (`RFC 4648`).
- The WebSocket server treats ciphertext and ratchet headers as strictly opaque byte payloads; it never decrypts, parses, transforms, or validates cryptographic internals.
- **Payload Ceiling & Media Scope**: The per-message transport ceiling is 64 KB (`MAX_PAYLOAD_BYTES: 65536`), allowing up to ~45 KB raw binary ciphertext (61,440 base64 characters) and 2 KB ratchet header (2,048 base64 characters). Media and attachments are out of scope for this version; no design has been chosen.

---

## 2. Authentication & JWT Contract

### Token Verification Rules
The WebSocket gateway enforces authentication matching Shantanu's REST API (`backend/src/middleware/auth.ts`):
1. **Algorithm**: Explicitly pinned to `["HS256"]`.
2. **Secret Handling**: The environment variable `JWT_SECRET` is passed **directly as a UTF-8 string** to `jwt.verify(token, JWT_SECRET, ...)`. It is **NOT** base64-decoded into a Buffer prior to verification. (Decoding it would produce mismatched HMAC keys and reject valid tokens).
3. **Issuer**: Enforced strictly as `"raksha-setu"`.
4. **Audience**: Enforced strictly as `"raksha-setu-api"`.
5. **Claims**: Expects payload containing at least:
   ```typescript
   {
     userId: string; // cuid
     role: "ADMIN" | "USER";
   }
   ```
6. **DB Approval Check**: Following cryptographic JWT verification, the gateway performs a read-only query on PostgreSQL:
   ```sql
   SELECT id, status, role FROM users WHERE id = $1;
   ```
   The socket is accepted only if the row exists and `status = 'APPROVED'`.

---

## 3. Protocol Events

### Connection Lifecycle
```
Client                                                  Server
  |                                                       |
  |--- [WebSocket Connect] ------------------------------>| (Timeout timer 5s started)
  |--- C->S auth { token } ------------------------------>|
  |<-- S->C auth:ok { userId } ---------------------------| (Authenticated; timeout cleared)
  |<-- S->C message:receive (undelivered offline backlog)-|
  |                                                       |
```

### Event Catalog

#### 1. `auth` (Client -> Server)
*Must be the first event sent immediately upon WebSocket connection. If not received within 5 seconds, server closes socket with `AUTH_TIMEOUT`.*
```json
{
  "v": 1,
  "event": "auth",
  "payload": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
  }
}
```

#### 2. `auth:ok` (Server -> Client)
*Dispatched upon successful JWT verification and user approval check.*
```json
{
  "v": 1,
  "event": "auth:ok",
  "payload": {
    "userId": "cuid-user-id"
  }
}
```

#### 3. `message:send` (Client -> Server)
*Dispatched to send a 1:1 or group encrypted message. Exactly one of `groupId` or `recipientId` must be provided.*
```json
{
  "v": 1,
  "event": "message:send",
  "id": "c1f7a24a-2f41-4d7a-8d76-bc3e7a17cf12",
  "payload": {
    "id": "c1f7a24a-2f41-4d7a-8d76-bc3e7a17cf12",
    "groupId": "cuid-group-id",
    "recipientId": null,
    "msgType": 0,
    "counter": 104,
    "ciphertext": "ZXhhbXBsZS1jaXBoZXJ0ZXh0LWJhc2U2NA==",
    "ratchetHeader": "ZXhhbXBsZS1yYXRjaGV0LWhlYWRlcg=="
  }
}
```

#### 4. `message:ack` (Server -> Client)
*Dispatched to the sender ONLY after database transaction commit.*
```json
{
  "v": 1,
  "event": "message:ack",
  "id": "c1f7a24a-2f41-4d7a-8d76-bc3e7a17cf12",
  "payload": {
    "id": "c1f7a24a-2f41-4d7a-8d76-bc3e7a17cf12",
    "status": "stored",
    "seq": 4501,
    "sentAt": "2026-10-03T00:15:30.123Z"
  }
}
```

#### 5. `message:receive` (Server -> Recipient)
*Dispatched in real-time or during offline catch-up.*
```json
{
  "v": 1,
  "event": "message:receive",
  "payload": {
    "id": "c1f7a24a-2f41-4d7a-8d76-bc3e7a17cf12",
    "senderId": "cuid-sender-id",
    "groupId": "cuid-group-id",
    "msgType": 0,
    "counter": 104,
    "ciphertext": "ZXhhbXBsZS1jaXBoZXJ0ZXh0LWJhc2U2NA==",
    "ratchetHeader": "ZXhhbXBsZS1yYXRjaGV0LWhlYWRlcg==",
    "sentAt": "2026-10-03T00:15:30.123Z",
    "seq": 4501
  }
}
```

#### 6. `message:delivered` (Client -> Server)
*Dispatched by recipient device once ciphertext is persisted locally.*
```json
{
  "v": 1,
  "event": "message:delivered",
  "payload": {
    "id": "c1f7a24a-2f41-4d7a-8d76-bc3e7a17cf12",
    "senderId": "cuid-sender-id"
  }
}
```
- **Payload Fields**:
  - `id` (string, UUID, required): The client message UUID (`client_msg_id`) or internal message ID being acknowledged.
  - `senderId` (string, optional): The user ID of the message sender. Clients **should** supply `senderId` to disambiguate deliveries and prevent cross-marking if two senders happen to reuse the same client message UUID.
- **Server Validation & Semantics**:
  - `senderId` is **optional on the server** for backward compatibility.
  - If `senderId` is provided, it must match the stored message sender (`m.sender_id`). If it does not match, the delivery update matches zero rows and the server returns error code `VALIDATION_FAILED` (`"Invalid message identifier"`).
  - If `senderId` is omitted, the server maintains the existing authenticated-recipient authorization checks, matching solely on the authenticated recipient (`recipient_id`) and message identifier.

*(For a consolidated walkthrough of all five client-server operational frames, see [Core 5-Frame Protocol Sequence in INTEGRATION.md](file:///Users/pruthvirajkharade/Documents/GitHub/RakshaSetu/docs/ws-gateway/INTEGRATION.md#core-5-frame-protocol-sequence-app-team-ready-examples)).*

#### 7. `presence:update` (Server -> Client)
*Broadcast to mutual group members when a contact connects or disconnects.*
```json
{
  "v": 1,
  "event": "presence:update",
  "payload": {
    "userId": "cuid-user-id",
    "online": true
  }
}
```

#### 8. `error` (Server -> Client)
*Dispatched on protocol or domain errors.*
```json
{
  "v": 1,
  "event": "error",
  "payload": {
    "error": "Human readable error description",
    "code": "ERROR_CODE"
  }
}
```

#### 9. `call:signal` (RESERVED)
*Slot reserved for WebRTC SDP / ICE signaling relay (Shravan's M5 milestone). The gateway preserves this event name for pass-through routing without inspection.*

---

## 4. Error and Close Code Reference

### Application Error Codes (in `error` frame payload)

| Code | HTTP Equivalent | Trigger Scenario |
|---|---|---|
| `AUTH_REQUIRED` | 401 | Frame received on unauthenticated connection. |
| `AUTH_INVALID` | 401 | Invalid signature, issuer, audience, or malformed JWT. |
| `AUTH_TIMEOUT` | 408 | Client did not provide `auth` within 5 seconds. |
| `USER_NOT_APPROVED` | 403 | User status is `PENDING` or `REJECTED`. |
| `SESSION_SUPERSEDED` | Close 4001 | User authenticated on a new connection. Older socket is terminated with close code 4001. |
| `SLOW_CONSUMER` | Close 4002 | Outbound send buffer exceeded high water mark. |
| `TOKEN_EXPIRED` | Close 4003 | JWT token reached its expiration (`exp`). |
| `ACCOUNT_DISABLED` | Close 4004 | User account status transitioned away from `APPROVED`. |
| `RATE_LIMITED` | Close 4005 | Connection exceeded token-bucket rate limit (repeated violations). |
| `VALIDATION_FAILED` | 400 | Zod envelope or schema parse failure. |
| `NOT_A_MEMBER` | 403 | Sender is not in the target group (`group_members`). |
| `RECIPIENT_NOT_FOUND` | 404 | 1:1 recipient does not exist or is not approved. |
| `COUNTER_REPLAY` | 409 | Counter $\le$ highest counter recorded for sender. |
| `PAYLOAD_TOO_LARGE` | 413 | WebSocket message exceeds maximum frame size. |
| `INTERNAL` | 500 | Database or internal server failure. |

### WebSocket Close Codes & Client Reconnection Strategy

| Close Code | Description | Client Action | Auto-Reconnect? |
|---|---|---|---|
| `1001` | Going Away (Server Graceful Shutdown) | Reconnect using exponential backoff + jitter. | **Yes** |
| `4001` | Session Superseded | Show "Signed in elsewhere". Do NOT auto-reconnect. | **No** |
| `4002` | Slow Consumer (Backpressure Exceeded) | Wait short delay to allow buffer to drain, then reconnect. | **Yes** (after delay) |
| `4003` | Token Expired | Refresh access token via REST `/auth/refresh`, then reconnect with new token. | **Yes** (after token refresh) |
| `4004` | Account Disabled / Rejected | Show account disabled / suspended message. Do NOT auto-reconnect. | **No** |
| `4005` | Rate Limited (Banned) | Back off significantly before attempting reconnect. | **Yes** (delayed backoff) |
| `1006` / abnormal | Transport Drop / Heartbeat Failure | Reconnect using exponential backoff + jitter. | **Yes** |

---

## 5. Gateway Semantics & Invariants

1. **Strict Idempotency**: If the client retries sending `(sender_id, client_msg_id)`, the server detects the duplicate, skips new row creation, and immediately re-emits the original `message:ack` with the existing `seq` and `sentAt`.
2. **Atomic Monotonic Counter**: In the same database transaction as the message insertion:
   ```sql
   INSERT INTO sender_counters (sender_id, last_counter)
   VALUES ($1, $2)
   ON CONFLICT (sender_id) DO UPDATE
   SET last_counter = EXCLUDED.last_counter
   WHERE sender_counters.last_counter < EXCLUDED.last_counter
   RETURNING last_counter;
   ```
   If no row is updated/returned, the transaction aborts with `COUNTER_REPLAY`.
3. **UTC Timestamps**: Timestamps are parsed and formatted as strict ISO-8601 UTC strings (`YYYY-MM-DDTHH:mm:ss.sssZ`).
4. **Session Supersession (One Active Socket)**: Authenticating on a new connection immediately terminates and closes any prior socket of that user with close code `4001` and error frame `SESSION_SUPERSEDED`. Clients must display "Signed in elsewhere" and **MUST NOT** auto-reconnect on 4001 to prevent reconnection loops. A frame already mid-transaction when a new socket connects may still commit; the new socket must use a counter higher than the last acked one.
5. **At-Least-Once Delivery**: The gateway delivers messages at-least-once via PostgreSQL `NOTIFY gw_msg` and periodic background backlog sweeps (`delivered_at IS NULL`). Clients **MUST** deduplicate incoming messages by message `id`.
6. **Cross-Instance Supersession Edge Case**: In multi-instance deployments, cross-instance kicks are propagated via `gw_kick`. In the rare edge case where two connections for the same user authenticate on different gateway instances at the exact same millisecond, both instances may cross-kick each other, resulting in both connections closing. Clients handle this gracefully via standard backoff reconnects unless closed with code `4001` or `4004`.
7. **Rate Limiting & In-Order Delivery**: When rate limits are exceeded, dropped `message:send` frames receive an `error` frame with the correlation `id` and code `RATE_LIMITED`. Dropped frames are **NOT** acked. The client **MUST** resend the same message `id` and monotonic `counter` in order before dispatching newer messages.
