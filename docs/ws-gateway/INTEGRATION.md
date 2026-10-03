# RakshaSetu Cross-Team Integration Guide

## 1. Flutter Client Integration (Smit)

### Message Ordering & Counter Invariant
- **Strict FIFO Resend**: The mobile client **MUST resend any unacknowledged messages in ascending order before transmitting new sends**.
  - The gateway enforces a strictly monotonic counter per sender in PostgreSQL (`WHERE last_counter < EXCLUDED.last_counter`).
  - If the client transmits message $N+1$ and then attempts to retry message $N$, the server will reject message $N$ with `COUNTER_REPLAY`.
- **Client-Side Deduplication**: The client **MUST deduplicate incoming messages by `id` (UUID)**.
  - On connection or reconnect, the server replays all undelivered rows (`delivered_at IS NULL`). If an acknowledgment was in flight during disconnection, duplicate delivery is possible.
- **Display Ordering**: Clients **MUST sort messages locally for display; `seq` is NOT commit-ordered or gap-free**.
  - PostgreSQL sequences allocate `seq` numbers at row insert time, which can complete out-of-order under concurrent transactions or leave gaps on rollback.
  - Delivery backlog draining relies strictly on `delivered_at IS NULL`, and the client sorts display history by `sent_at` / `seq`.
- **Envelope & Binary Fields**:
  - Transmit all frames as JSON: `{"v":1,"event":"...","id":"...","payload":{...}}`.
  - Cryptographic fields (`ciphertext`, `ratchetHeader`) **MUST** be standard base64 strings (`RFC 4648`).
  - **Payload Ceiling & Media Scope**: The per-message payload ceiling is 64 KB (`MAX_PAYLOAD_BYTES: 65536`), supporting ~45 KB binary ciphertext (61,440 base64 chars) and 2 KB ratchet header. Media and attachments are out of scope for this version; no design has been chosen.
- **Session Supersession (Close Code 4001)**:
  - When disconnected with WebSocket close code `4001` (`SESSION_SUPERSEDED`), the client **MUST NOT auto-reconnect**.
  - Display a "Signed in elsewhere" prompt to the user to prevent continuous reconnection loops.
  - A frame already mid-transaction when a new socket connects may still commit; the new socket must use a counter higher than the last acked one.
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
    environment:
      NODE_ENV: development
      PORT: "3001"
      DATABASE_URL: postgresql://postgres@db:5432/raksha_setu?schema=public
      JWT_SECRET: ${JWT_SECRET}
      ALLOWED_ORIGINS: http://localhost:5173
      LOG_LEVEL: info
    ports:
      - "3001:3001"
    depends_on:
      db:
        condition: service_healthy
```
