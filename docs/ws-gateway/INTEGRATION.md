# RakshaSetu Cross-Team Integration Guide

## 1. Flutter Client Integration (Smit)

### Message Ordering & Counter Invariant
- **Strict FIFO Resend**: The mobile client **MUST resend any unacknowledged messages in ascending order before transmitting new sends**.
  - The gateway enforces a strictly monotonic counter per sender in PostgreSQL (`WHERE last_counter < EXCLUDED.last_counter`).
  - If the client transmits message $N+1$ and then attempts to retry message $N$, the server will reject message $N$ with `COUNTER_REPLAY`.
- **At-Least-Once Delivery & Deduplication**:
  - The server guarantees at-least-once delivery via `NOTIFY gw_msg` and background sweeps (`delivered_at IS NULL`).
  - The client **MUST deduplicate incoming messages by `id` (UUID)**. If an acknowledgment or network frame was in flight during disconnection, duplicate delivery is expected.
- **Display Ordering**: Clients **MUST sort messages locally for display; `seq` is NOT commit-ordered or gap-free**.
  - PostgreSQL sequences allocate `seq` numbers at row insert time, which can complete out-of-order under concurrent transactions or leave gaps on rollback.
  - Delivery backlog draining relies strictly on `delivered_at IS NULL`, and the client sorts display history by `sent_at` / `seq`.
- **Envelope & Binary Fields**:
  - Transmit all frames as JSON: `{"v":1,"event":"...","id":"...","payload":{...}}`.
  - Cryptographic fields (`ciphertext`, `ratchetHeader`) **MUST** be standard base64 strings (`RFC 4648`).
  - **Payload Ceiling & Media Scope**: The per-message payload ceiling is 64 KB (`MAX_PAYLOAD_BYTES: 65536`), supporting ~45 KB binary ciphertext (61,440 base64 chars) and 2 KB ratchet header. Media and attachments are out of scope for this version; no design has been chosen.
- **Close Codes & Reconnection Policy**:
  - `1001` (Going Away / Server Shutdown): Server is gracefully terminating. **Reconnect** with exponential backoff and jitter.
  - `4001` (`SESSION_SUPERSEDED`): Another connection authenticated for this user. **DO NOT reconnect**. Display "Signed in elsewhere". (Note: A frame mid-transaction on the old socket may still commit; the new socket must use a counter higher than the last acked one.)
  - `4002` (`SLOW_CONSUMER`): Backpressure limit reached (send buffer full). **Reconnect** after a short delay to allow client network buffers to clear.
  - `4003` (`TOKEN_EXPIRED`): The JWT access token expired. Client **MUST refresh** via REST `/auth/refresh` before **reconnecting** with the fresh token.
  - `4004` (`ACCOUNT_DISABLED`): Periodic background check found user is no longer `APPROVED` (e.g. `SUSPENDED` / `REJECTED`). **DO NOT reconnect**. Inform the user.
  - `4005` (`RATE_LIMITED`): Repeated token-bucket limit violations. **Reconnect** after substantial backoff delay. Dropped `message:send` frames receive an error frame with the matching `id` and code `RATE_LIMITED`; dropped frames are **NOT** acked, and the client must resend the same `id` and monotonic `counter` in order before newer messages.
  - Abnormal Disconnect / `1006`: Transport dropped or missed heartbeat ping/pong. **Reconnect** with exponential backoff and jitter.
- **Simultaneous Connect Edge Case (Multi-Instance)**:
  - If a user opens two connections to different gateway instances at the exact same millisecond, both instances may detect the duplicate and cross-kick each other with `gw_kick`. The client handles this gracefully via standard backoff reconnects unless closed with code `4001` or `4004`.
- **Delivery Receipts**:
  - Immediately upon persisting received ciphertext locally, send `message:delivered` with payload `{"id": "<uuid>"}`.

---

## 2. Cryptographic Layer Integration (Shravan)

### Replay Defense & Device Scope
- **One Active Device Per User**: The gateway architecture strictly enforces **one active device per user**.
  - Authenticating on a new connection automatically supersedes and closes any older socket of that user with error frame `SESSION_SUPERSEDED` and close code `4001`. Clients **MUST NOT** auto-reconnect on 4001 (show "Signed in elsewhere"). A frame already mid-transaction when a new socket connects may still commit; the new socket must use a counter higher than the last acked one.
  - **Flag for Shravan**: The atomic counter in `sender_counters` is currently scoped **per sender** (`sender_id`). If multi-device support is introduced in future milestones, counter scoping must be extended to `(sender_id, device_id)`. The column `device_id` is already provisioned on the `messages` table.
- **Prekey Tables**:
  - Tables `signed_prekeys` and `one_time_prekeys` are defined in the schema and indexed on `(user_id, key_id)` with CASCADE deletes on `user_id`.
  - The gateway treats all cryptographic bytes as opaque buffers; no key parsing or ratchet state inspection is performed server-side.

---

## 3. Backend REST API Integration (Shantanu)

### JWT Authentication Alignment
- Verified algorithm: `HS256`.
- Verified issuer: `"raksha-setu"`.
- Verified audience: `"raksha-setu-api"`.
- Verified secret handling: `JWT_SECRET` is passed **directly as a UTF-8 string** to `jwt.verify` (matching `backend/src/middleware/auth.ts`).

### Proposed Docker Compose Snippet
*(For Shantanu's review; do not edit root docker-compose.yml directly)*
```yaml
  ws-gateway:
    build:
      context: ./ws-gateway
    env_file:
      - ./backend/.env
    environment:
      NODE_ENV: development
      PORT: "3001"
      DATABASE_URL: postgresql://postgres@db:5432/raksha_setu?schema=public
      ALLOWED_ORIGINS: http://localhost:5173
      LOG_LEVEL: info
    ports:
      - "3001:3001"
    depends_on:
      db:
        condition: service_healthy
```
